const { Queue, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");

async function main() {
    if (!redisClient.isOpen) await redisClient.connect();
    const requestedId = process.argv[2]?.trim();
    const safeId = requestedId?.replace(/[^a-zA-Z0-9_-]/g, "-");
    const jobId = safeId ? `demo-${safeId}` : `demo-${Date.now()}`;
    const alwaysFail = process.argv[3] === "--always-fail";

    const queue = new Queue("parkshare-demo", {
        connection: createNodeRedisClient(redisClient),
    });

    try {
        const job = await queue.add(
            "hello",
            {
                message: "ParkShare BullMQ demo",
                failAttempts: alwaysFail ? 99 : 2,
                queuedAt: new Date().toISOString(),
            },
            {
                jobId,
                attempts: 3,
                backoff: {
                    type: "exponential",
                    delay: 1000,
                },
                removeOnComplete: 100,
                removeOnFail: 100,
            }
        );
        console.log("Queued demo job", job.id);
    } finally {
        await queue.close();
        if (redisClient.isOpen) await redisClient.quit();
    }
}

main().catch(async error => {
    console.error("Could not enqueue demo job", error.name);
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    process.exitCode = 1;
});
