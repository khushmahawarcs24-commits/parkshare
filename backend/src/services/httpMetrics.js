class HttpMetrics {
    constructor() {
        this.requests = new Map();
        this.duration = new Map();
    }

    record({ method, route, statusCode, durationMs }) {
        const safeMethod = /^[A-Z]{3,12}$/.test(method) ? method : "OTHER";
        const safeRoute = typeof route === "string" && route.startsWith("/") ? route : "unmatched";
        const safeStatus = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 500;
        const key = `${safeMethod}\u0000${safeRoute}\u0000${safeStatus}`;
        this.requests.set(key, (this.requests.get(key) || 0) + 1);
        const duration = this.duration.get(key) || { count: 0, sum: 0 };
        duration.count += 1;
        duration.sum += Math.max(0, Number(durationMs) || 0) / 1000;
        this.duration.set(key, duration);
    }

    render({ uptimeSeconds = process.uptime(), memoryRssBytes = process.memoryUsage().rss, workers = {}, refunds = {}, queues = {} } = {}) {
        const lines = [
            "# HELP parkshare_http_requests_total Completed HTTP requests.",
            "# TYPE parkshare_http_requests_total counter",
        ];
        for (const [key, count] of this.requests) {
            const [method, route, status] = key.split("\u0000");
            const labels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}"`;
            lines.push(`parkshare_http_requests_total{${labels}} ${count}`);
        }
        lines.push(
            "# HELP parkshare_http_request_duration_seconds_sum Sum of completed HTTP request durations.",
            "# TYPE parkshare_http_request_duration_seconds_sum counter",
            "# HELP parkshare_http_request_duration_seconds_count Number of completed HTTP requests with duration measurements.",
            "# TYPE parkshare_http_request_duration_seconds_count counter",
        );
        for (const [key, duration] of this.duration) {
            const [method, route, status] = key.split("\u0000");
            const labels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${status}"`;
            lines.push(`parkshare_http_request_duration_seconds_sum{${labels}} ${duration.sum}`);
            lines.push(`parkshare_http_request_duration_seconds_count{${labels}} ${duration.count}`);
        }
        lines.push(
            "# HELP parkshare_process_uptime_seconds Process uptime in seconds.",
            "# TYPE parkshare_process_uptime_seconds gauge",
            `parkshare_process_uptime_seconds ${Math.max(0, Number(uptimeSeconds) || 0)}`,
            "# HELP parkshare_process_resident_memory_bytes Resident memory in bytes.",
            "# TYPE parkshare_process_resident_memory_bytes gauge",
            `parkshare_process_resident_memory_bytes ${Math.max(0, Number(memoryRssBytes) || 0)}`,
            "# HELP parkshare_worker_heartbeat Worker heartbeat is present and fresh.",
            "# TYPE parkshare_worker_heartbeat gauge",
        );
        for (const [worker, ready] of Object.entries(workers)) {
            if (/^[a-z][a-z0-9_-]{0,31}$/.test(worker)) {
                lines.push(`parkshare_worker_heartbeat{worker="${worker}"} ${ready ? 1 : 0}`);
            }
        }
        lines.push(
            "# HELP parkshare_refund_requests Unresolved refund requests by operational state.",
            "# TYPE parkshare_refund_requests gauge",
        );
        for (const status of ["PENDING_APPROVAL", "PENDING_APPROVAL_OVERDUE", "SUBMITTED_OVERDUE", "FAILED"]) {
            const count = Math.max(0, Number(refunds[status]) || 0);
            lines.push(`parkshare_refund_requests{status="${status}"} ${count}`);
        }
        lines.push(
            "# HELP parkshare_queue_jobs BullMQ jobs by queue and state.",
            "# TYPE parkshare_queue_jobs gauge",
        );
        for (const [queue, snapshot] of Object.entries(queues)) {
            if (!/^[a-z][a-z0-9_-]{0,31}$/.test(queue)) continue;
            for (const state of ["waiting", "active", "delayed", "failed"]) {
                const count = Math.max(0, Number(snapshot?.[state]) || 0);
                lines.push(`parkshare_queue_jobs{queue="${queue}",state="${state}"} ${count}`);
            }
        }
        lines.push(
            "# HELP parkshare_queue_oldest_waiting_job_age_seconds Age of the oldest waiting BullMQ job.",
            "# TYPE parkshare_queue_oldest_waiting_job_age_seconds gauge",
        );
        for (const [queue, snapshot] of Object.entries(queues)) {
            if (!/^[a-z][a-z0-9_-]{0,31}$/.test(queue)) continue;
            const age = Math.max(0, Number(snapshot?.oldestWaitingJobAgeSeconds) || 0);
            lines.push(`parkshare_queue_oldest_waiting_job_age_seconds{queue="${queue}"} ${age}`);
        }
        return `${lines.join("\n")}\n`;
    }
}

function escapeLabel(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

module.exports = { HttpMetrics };
