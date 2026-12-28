const QUEUE_NAMES = Object.freeze({
    demo: "parkshare-demo",
    reminders: "parkshare-booking-reminders",
    expiry: "parkshare-booking-expiry",
    review: "parkshare-booking-review",
    refund: "parkshare-refund-reconcile",
});

const QUEUE_STATES = Object.freeze(["waiting", "active", "delayed", "failed"]);

function normalizeCount(value) {
    const count = Number(value);
    return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

async function readQueueSnapshot(queue, nowMs = Date.now()) {
    const counts = await queue.getJobCounts(...QUEUE_STATES);
    const snapshot = Object.fromEntries(QUEUE_STATES.map(state => [state, normalizeCount(counts?.[state])]));
    snapshot.oldestWaitingJobAgeSeconds = 0;

    if (snapshot.waiting > 0) {
        const [oldestJob] = await queue.getJobs(["waiting"], 0, 0, true);
        const timestamp = Number(oldestJob?.timestamp);
        if (Number.isFinite(timestamp) && timestamp > 0) {
            snapshot.oldestWaitingJobAgeSeconds = Math.max(0, (nowMs - timestamp) / 1000);
        }
    }

    return snapshot;
}

function createQueueMetricsCollector({ queueFactory, queueNames = QUEUE_NAMES, now = Date.now } = {}) {
    if (typeof queueFactory !== "function") throw new TypeError("queueFactory must be a function");
    const queuePromises = new Map();
    let closed = false;

    function getQueue(label, queueName) {
        if (!queuePromises.has(label)) {
            const promise = Promise.resolve()
                .then(() => queueFactory(queueName, label))
                .catch(error => {
                    queuePromises.delete(label);
                    throw error;
                });
            queuePromises.set(label, promise);
        }
        return queuePromises.get(label);
    }

    return {
        async collect() {
            if (closed) throw new Error("Queue metrics collector is closed");
            const entries = await Promise.all(Object.entries(queueNames).map(async ([label, queueName]) => {
                const queue = await getQueue(label, queueName);
                return [label, await readQueueSnapshot(queue, now())];
            }));
            return Object.fromEntries(entries);
        },

        async close() {
            if (closed) return;
            closed = true;
            const closing = [...queuePromises.values()].map(async promise => {
                const queue = await promise;
                if (typeof queue.close === "function") await queue.close();
            });
            const results = await Promise.allSettled(closing);
            for (const result of results) {
                if (result.status === "rejected") {
                    console.error("Queue metrics connection close failed", result.reason?.name || "Error");
                }
            }
        },
    };
}

module.exports = { QUEUE_NAMES, QUEUE_STATES, createQueueMetricsCollector, readQueueSnapshot };
