const { Worker, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");
const { attachWorkerHeartbeat } = require("./workerHeartbeat");

const queueName = "parkshare-demo";
let worker;
let shuttingDown = false;
let stopHeartbeat = async () => {};

async function start() {
    if (!redisClient.isOpen) await redisClient.connect();

    worker = new Worker(
        queueName,
        async job => {
            console.log("Processing demo job", job.id, "attempt", job.attemptsMade + 1);
            if (job.attemptsMade < (job.data.failAttempts ?? 0)) {
                throw new Error("Simulated transient failure for retry practice.");
            }
            console.log("Demo job payload", job.name, job.data);
            return { processedAt: new Date().toISOString() };
        },
        { connection: createNodeRedisClient(redisClient) }
    );
    stopHeartbeat = attachWorkerHeartbeat(worker, redisClient, "demo");

    worker.on("completed", job => {
        console.log("Demo job completed", job.id);
    });

    worker.on("failed", (job, error) => {
        if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
            console.error("Demo job exhausted retries", job.id, error.message);
        } else {
            console.error("Demo job attempt failed; retry pending", job?.id, error.message);
        }
    });

    worker.on("error", error => {
        console.error("BullMQ worker error", error.name);
    });

    console.log(`Worker listening on queue ${queueName}`);
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Worker received ${signal}, closing gracefully.`);

    try {
        if (worker) await worker.close();
        await stopHeartbeat();
        if (redisClient.isOpen) await redisClient.quit();
        process.exitCode = 0;
    } catch (error) {
        console.error("Worker shutdown error", error.name);
        process.exitCode = 1;
    }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start().catch(async error => {
    console.error("Worker startup failed", error.name);
    await stopHeartbeat();
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    process.exitCode = 1;
});
