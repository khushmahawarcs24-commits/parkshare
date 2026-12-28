const { Queue, Worker, createNodeRedisClient } = require("bullmq");
const redisClient = require("../config/redis");
const db = require("../config/db");
const sendBookingReminders = require("../services/bookingReminderService");
const { attachWorkerHeartbeat } = require("./workerHeartbeat");

const queueName = "parkshare-booking-reminders";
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
        "booking-reminders-every-minute",
        { every: 60_000 },
        {
            name: "send-booking-reminders",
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
            const inserted = await sendBookingReminders();
            console.log("Booking reminder job completed", { inserted });
            return { inserted };
        },
        { connection: createNodeRedisClient(redisClient) }
    );
    stopHeartbeat = attachWorkerHeartbeat(worker, redisClient, "reminders");

    worker.on("failed", (job, error) => {
        console.error("Booking reminder job attempt failed", job?.id, error.name);
    });
    worker.on("error", error => {
        console.error("Booking reminder worker error", error.name);
    });

    console.log("Booking reminder scheduler and worker started.");
}

async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Booking reminder worker received ${signal}, closing gracefully.`);

    try {
        if (worker) await worker.close();
        await stopHeartbeat();
        if (queue) await queue.close();
        if (redisClient.isOpen) await redisClient.quit();
        await db.end();
        process.exitCode = 0;
    } catch (error) {
        console.error("Booking reminder worker shutdown error", error.name);
        process.exitCode = 1;
    }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

start().catch(async error => {
    console.error("Booking reminder worker startup failed", error.name);
    await stopHeartbeat();
    if (queue) await queue.close().catch(() => {});
    if (redisClient.isOpen) await redisClient.quit().catch(() => {});
    await db.end().catch(() => {});
    process.exitCode = 1;
});
