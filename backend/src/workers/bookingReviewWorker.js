const { Queue, Worker, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");
const db = require("../config/db");
const reviewEndedBookings = require("../services/reviewEndedBookings");
const { attachWorkerHeartbeat } = require("./workerHeartbeat");

const queueName = "parkshare-booking-review";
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
        "booking-review-every-minute",
        { every: 60_000 },
        {
            name: "review-ended-bookings",
            data: {},
            opts: {
                attempts: 5,
                backoff: { type: "exponential", delay: 2000 },
                removeOnComplete: 100,
                removeOnFail: 100,
            },
        }
    );

    worker = new Worker(
        queueName,
        async () => {
            const reviewed = await reviewEndedBookings();
            console.log("Booking review job completed", { reviewed });
            return { reviewed };
        },
        { connection: createNodeRedisClient(redisClient) }
    );
    stopHeartbeat = attachWorkerHeartbeat(worker, redisClient, "review");

    worker.on("failed", (job, error) => {
        console.error("Booking review job attempt failed", job?.id, error.name);
    });
    worker.on("error", error => {
        console.error("Booking review worker error", error.name);
    });

    console.log("Booking review scheduler and worker started.");
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Booking review worker received ${signal}, closing gracefully.`);

    try {
        if (worker) await worker.close();
        await stopHeartbeat();
        if (queue) await queue.close();
        if (redisClient.isOpen) await redisClient.quit();
        await db.end();
        process.exitCode = 0;
    } catch (error) {
        console.error("Booking review worker shutdown error", error.name);
        process.exitCode = 1;
    }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start().catch(async error => {
    console.error("Booking review worker startup failed", error.name);
    await stopHeartbeat();
    if (queue) await queue.close().catch(() => {});
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    await db.end().catch(() => {});
    process.exitCode = 1;
});
