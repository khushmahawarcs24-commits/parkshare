const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_TTL_SECONDS = 40;

function attachWorkerHeartbeat(worker, redisClient, workerName) {
    const key = `parkshare:health:${workerName}`;
    let interval;

    async function writeHeartbeat() {
        try {
            await redisClient.set(key, "ready", { EX: HEARTBEAT_TTL_SECONDS });
        } catch (error) {
            console.error(`Worker heartbeat update failed (${workerName})`, error.name);
        }
    }

    worker.on("ready", () => {
        if (interval) clearInterval(interval);
        console.log(`Worker heartbeat active (${workerName}).`);
        void writeHeartbeat();
        interval = setInterval(() => void writeHeartbeat(), HEARTBEAT_INTERVAL_MS);
        interval.unref();
    });

    return async function stopHeartbeat() {
        if (interval) clearInterval(interval);
        try {
            if (redisClient.isOpen) await redisClient.del(key);
        } catch (error) {
            console.error(`Worker heartbeat cleanup failed (${workerName})`, error.name);
        }
    };
}

module.exports = { attachWorkerHeartbeat };
