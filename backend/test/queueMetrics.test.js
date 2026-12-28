const test = require("node:test");
const assert = require("node:assert/strict");
const { createQueueMetricsCollector, readQueueSnapshot } = require("../src/services/queueMetrics");

test("collects queue counts and calculates oldest waiting job age", async () => {
    const calls = [];
    const queue = {
        async getJobCounts(...states) {
            calls.push(["counts", ...states]);
            return { waiting: 2, active: 1, delayed: 4, failed: 0 };
        },
        async getJobs(...args) {
            calls.push(["jobs", ...args]);
            return [{ timestamp: 90_000 }];
        },
    };
    const result = await readQueueSnapshot(queue, 120_000);
    assert.deepEqual(result, {
        waiting: 2,
        active: 1,
        delayed: 4,
        failed: 0,
        oldestWaitingJobAgeSeconds: 30,
    });
    assert.deepEqual(calls[1], ["jobs", ["waiting"], 0, 0, true]);
});

test("does not fetch waiting jobs for an empty queue and clamps invalid counts", async () => {
    let getJobsCalls = 0;
    const result = await readQueueSnapshot({
        async getJobCounts() {
            return { waiting: "not-a-number", active: -3, delayed: 0, failed: 1.5 };
        },
        async getJobs() {
            getJobsCalls += 1;
            return [];
        },
    });
    assert.deepEqual(result, {
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        oldestWaitingJobAgeSeconds: 0,
    });
    assert.equal(getJobsCalls, 0);
});

test("caches queue connections and closes each one once", async () => {
    let creations = 0;
    let closes = 0;
    const collector = createQueueMetricsCollector({
        queueNames: { expiry: "parkshare-booking-expiry" },
        now: () => 50_000,
        queueFactory: async () => {
            creations += 1;
            return {
                async getJobCounts() { return { waiting: 0, active: 0, delayed: 1, failed: 0 }; },
                async getJobs() { return []; },
                async close() { closes += 1; },
            };
        },
    });
    await collector.collect();
    await collector.collect();
    await collector.close();
    await collector.close();
    assert.equal(creations, 1);
    assert.equal(closes, 1);
});
