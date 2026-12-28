const { Queue, createNodeRedisClient } = require("bullmq");
const { createClient } = require("redis");
const { createQueueMetricsCollector } = require("./queueMetrics");

const queueMetrics = createQueueMetricsCollector({
    queueFactory: async queueName => {
        const client = createClient({
            url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
        });
        client.on("error", error => {
            console.error("Queue metrics Redis client error", error.name);
        });

        try {
            await client.connect();
            const queue = new Queue(queueName, {
                connection: createNodeRedisClient(client),
            });
            return {
                getJobCounts: (...states) => queue.getJobCounts(...states),
                getJobs: (...args) => queue.getJobs(...args),
                close: async () => {
                    try {
                        await queue.close();
                    } finally {
                        if (client.isOpen) await client.quit();
                    }
                },
            };
        } catch (error) {
            if (client.isOpen) await client.quit().catch(() => {});
            throw error;
        }
    },
});

module.exports = queueMetrics;
