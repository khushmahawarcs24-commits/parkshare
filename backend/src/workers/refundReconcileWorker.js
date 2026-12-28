const { Queue, Worker, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");
const db = require("../config/db");
const { reconcileRefunds } = require("../services/refundService");
const { attachWorkerHeartbeat } = require("./workerHeartbeat");

const queueName = "parkshare-refund-reconcile";
let queue;
let worker;
let shuttingDown = false;
let stopHeartbeat = async () => {};

async function start() {
    if (!redisClient.isOpen) await redisClient.connect();

    queue = new Queue(queueName, {
        connection: createNodeRedisClient(redisClient),
    });

    await queue.upsertJobScheduler(
        "refund-reconcile-every-minute",
        { every: 60_000 },
        {
            name: "reconcile-pending-refunds",
            data: {},
            opts: {
                attempts: 3,
                backoff: { type: "exponential", delay: 5000 },
                removeOnComplete: 100,
                removeOnFail: 100,
            },
        }
    );

    worker = new Worker(
        queueName,
        async () => {
            await reconcileRefunds();
            console.log("Refund reconciliation cycle completed.");
        },
        { connection: createNodeRedisClient(redisClient) }
    );
    stopHeartbeat = attachWorkerHeartbeat(worker, redisClient, "refund");

    worker.on("failed", (job, error) => {
        console.error("Refund reconciliation job failed", job?.id, error.name);
    });
    worker.on("error", error => {
        console.error("Refund reconciliation worker error", error.name);
    });

    console.log("Refund reconciliation scheduler and worker started.");
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Refund worker received ${signal}, closing gracefully.`);

    try {
        if (worker) await worker.close();
        await stopHeartbeat();
        if (queue) await queue.close();
        if (redisClient.isOpen) await redisClient.quit();
        await db.end();
        process.exitCode = 0;
    } catch (error) {
        console.error("Refund worker shutdown error", error.name);
        process.exitCode = 1;
    }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start().catch(async error => {
    console.error("Refund worker startup failed", error.name);
    await stopHeartbeat();
    if (queue) await queue.close().catch(() => {});
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    await db.end().catch(() => {});
    process.exitCode = 1;
});
