const redisClient = require("../config/redis");

async function checkWorkerHeartbeat(workerName) {
    if (!workerName) throw new Error("Worker name argument is required.");
    if (!redisClient.isOpen) await redisClient.connect();

    const ttl = await redisClient.ttl(`parkshare:health:${workerName}`);
    await redisClient.quit();

    if (ttl <= 0) process.exitCode = 1;
}

checkWorkerHeartbeat(process.argv[2]).catch(async error => {
    console.error("Worker health check failed", error.name);
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    process.exitCode = 1;
});
