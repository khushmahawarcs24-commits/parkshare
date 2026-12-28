
require("./src/config/environment");
const { createServer } = require("node:http");

const missing = ["JWT_SECRET","RAZORPAY_KEY_ID","RAZORPAY_KEY_SECRET","RAZORPAY_WEBHOOK_SECRET"].filter(key => !process.env[key]?.trim());
if (missing.length) throw new Error("Missing configuration: " + missing.join(", "));
const PORT = process.env.PORT || 5000;
const redisClient = require("./src/config/redis");
const db = require("./src/config/db");
const queueMetrics = require("./src/services/queueMetricsRuntime");
let server;

let shuttingDown = false;

function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`API received ${signal}, stopping new requests.`);

    const forceCloseTimer = setTimeout(() => {
        console.error("Shutdown grace period ended, closing remaining HTTP connections.");
        server.closeAllConnections();
    }, 10_000);
    forceCloseTimer.unref();

    server.close(async error => {
        clearTimeout(forceCloseTimer);

        if (error) {
            console.error("HTTP server shutdown error", error.name);
            process.exitCode = 1;
        }

        try {
            await queueMetrics.close();
            if (redisClient.isOpen) await redisClient.quit();
            await db.end();
            console.log("API connections closed.");
        } catch (closeError) {
            console.error("API dependency shutdown error", closeError.name);
            process.exitCode = 1;
        }
    });
}

async function start() {
    try {
        // Rate-limit stores initialize while app.js is loaded, so Redis must
        // already be connected before requiring the application.
        await redisClient.connect();
    } catch (error) {
        console.error("Redis connection failed:", error.name);
        try {
            if (redisClient.isOpen) await redisClient.quit();
            await db.end();
        } catch (closeError) {
            console.error("Startup cleanup failed:", closeError.name);
        }
        process.exitCode = 1;
        return;
    }

    const app = require("./src/app");
    server = createServer(app);
    server.headersTimeout = 15_000;
    server.requestTimeout = 120_000;
    server.keepAliveTimeout = 5_000;

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));

    server.listen(PORT, process.env.HOST || "127.0.0.1", () => {
        console.log(`Server running on port ${PORT}`);
        console.log("ParkShare API started.");
    });
}

start().catch((error) => {
    console.error("API startup failed:", error.name);
    process.exitCode = 1;
});
