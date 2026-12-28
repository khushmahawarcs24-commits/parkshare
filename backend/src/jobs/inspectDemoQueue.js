const { Queue, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");

async function main() {
    if (!redisClient.isOpen) await redisClient.connect();

    const queue = new Queue("parkshare-demo", {
        connection: createNodeRedisClient(redisClient),
    });

    try {
        const counts = await queue.getJobCounts(
            "waiting",
            "active",
            "completed",
            "failed",
            "delayed"
        );
        console.log("Demo queue counts", counts);

        const failedJobs = await queue.getJobs(["failed"], 0, 19);
        for (const job of failedJobs) {
            console.log("Failed demo job", {
                id: job.id,
                name: job.name,
                attemptsMade: job.attemptsMade,
                reason: job.failedReason,
            });
        }
    } finally {
        await queue.close();
        if (redisClient.isOpen) await redisClient.quit();
    }
}

main().catch(async error => {
    console.error("Could not inspect demo queue", error.name);
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    process.exitCode = 1;
});
