const test = require("node:test");
const assert = require("node:assert/strict");
const { HttpMetrics } = require("../src/services/httpMetrics");

test("records request totals and duration using route templates", () => {
    const metrics = new HttpMetrics();
    metrics.record({ method: "GET", route: "/api/bookings/:id", statusCode: 200, durationMs: 25 });
    metrics.record({ method: "GET", route: "/api/bookings/:id", statusCode: 200, durationMs: 75 });
    const output = metrics.render({ uptimeSeconds: 12, memoryRssBytes: 4096 });
    assert.ok(output.includes('parkshare_http_requests_total{method="GET",route="/api/bookings/:id",status="200"} 2'));
    assert.ok(output.includes('parkshare_http_request_duration_seconds_sum{method="GET",route="/api/bookings/:id",status="200"} 0.1'));
    assert.ok(output.includes('parkshare_http_request_duration_seconds_count{method="GET",route="/api/bookings/:id",status="200"} 2'));
});

test("uses a bounded fallback route and escapes label values", () => {
    const metrics = new HttpMetrics();
    metrics.record({ method: "bad method", route: "https://private.example/user?id=secret", statusCode: 700, durationMs: -1 });
    const output = metrics.render({ workers: { reminders: true, refund: false }, refunds: { FAILED: 2 } });
    assert.match(output, /method="OTHER",route="unmatched",status="500"/);
    assert.doesNotMatch(output, /private\.example|secret/);
    assert.match(output, /parkshare_worker_heartbeat\{worker="reminders"\} 1/);
    assert.match(output, /parkshare_worker_heartbeat\{worker="refund"\} 0/);
    assert.match(output, /parkshare_refund_requests\{status="FAILED"\} 2/);
});

test("renders bounded queue counts and oldest waiting-job age", () => {
    const metrics = new HttpMetrics();
    const output = metrics.render({
        queues: {
            reminders: { waiting: 3, active: 1, delayed: 2, failed: 0, oldestWaitingJobAgeSeconds: 125 },
            "untrusted/queue": { waiting: 999, oldestWaitingJobAgeSeconds: 999 },
        },
    });
    assert.match(output, /parkshare_queue_jobs\{queue="reminders",state="waiting"\} 3/);
    assert.match(output, /parkshare_queue_jobs\{queue="reminders",state="delayed"\} 2/);
    assert.match(output, /parkshare_queue_oldest_waiting_job_age_seconds\{queue="reminders"\} 125/);
    assert.doesNotMatch(output, /untrusted\/queue/);
});
