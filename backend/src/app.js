require("./config/environment");
const { randomUUID } = require("node:crypto");
const express = require("express");
const cors = require("cors");
const db = require("./config/db");
const redisClient = require("./config/redis");
const authRoutes = require("./routes/authRoutes");
const parkingRoutes = require("./routes/parkingRoutes");
const bookingRoutes = require("./routes/bookingRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const vehicleRoutes = require("./routes/vehicleRoutes");
const userRoutes = require("./routes/userRoutes");
const reviewRoutes = require("./routes/reviewRoutes");
const app = express();
app.set("trust proxy", require("./config/trustProxyHops")(process.env.TRUST_PROXY_HOPS));
app.use((req, res, next) => {
    const requestId = randomUUID();
    const startedAt = process.hrtime.bigint();
    req.requestId = requestId;
    res.setHeader("X-Request-ID", requestId);

    res.on("finish", () => {
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        const route = req.route?.path ? `${req.baseUrl || ""}${req.route.path}` : "unmatched";
        metrics.record({ method: req.method, route, statusCode: res.statusCode, durationMs });
        console.log(JSON.stringify({
            type: "http_request",
            requestId,
            method: req.method,
            statusCode: res.statusCode,
            durationMs: Math.round(durationMs),
        }));
    });

    next();
});
const notificationRoutes = require("./routes/notificationRoutes");
const ownerRoutes = require("./routes/ownerRoutes");
const adminRoutes = require("./routes/adminRoutes");
const reportRoutes = require("./routes/reportRoutes");
const apiRateLimiter = require("./middleware/apiRateLimiter");
const { HttpMetrics } = require("./services/httpMetrics");
const queueMetrics = require("./services/queueMetricsRuntime");
const metrics = new HttpMetrics();





const origins = (process.env.FRONTEND_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173")
    .split(",").map(value => value.trim()).filter(Boolean);
app.use(require("helmet")({
    contentSecurityPolicy: {useDefaults:false,directives:{defaultSrc:["'none'"],frameAncestors:["'none'"],baseUri:["'none'"]}},
    crossOriginResourcePolicy:{policy:"cross-origin"},
    strictTransportSecurity:process.env.NODE_ENV==="production" ? {maxAge:31536000,includeSubDomains:false} : false
}));
app.use((req,res,next)=>{ res.set("Cache-Control","no-store"); next(); });
app.use(cors({ origin: origins }));
app.use("/api", apiRateLimiter);
app.use(express.json({
    verify: (req, res, buf) => {
        if (req.path === "/api/payments/webhook") {
            req.rawBody = buf;
        }
    }
}));
app.use((req, res, next) => {
    req.body ??= {};
    next();
});
app.use("/api/payments", paymentRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/parking", parkingRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/vehicles", vehicleRoutes);
app.use("/api/reviews", reviewRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/owner", ownerRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/reports", reportRoutes);




app.get("/", (req, res) => {
    res.json({
        message: "ParkShare API is running"
    });
});


app.get("/health", (req,res) => res.sendStatus(200));
app.get("/ready", async (req,res) => {
    try {
        await db.query("SELECT 1");
        if (!redisClient.isReady) return res.sendStatus(503);
        await redisClient.ping();
        return res.sendStatus(200);
    }
    catch { res.sendStatus(503); }
});

app.get("/metrics", async (req, res) => {
    if (process.env.METRICS_ENABLED !== "true") return res.sendStatus(404);
    try {
        const workerNames = ["demo", "reminders", "expiry", "review", "refund"];
        const [heartbeats, refundResult, queues] = await Promise.all([
            redisClient.mGet(workerNames.map(name => `parkshare:health:${name}`)),
            db.query(`SELECT
                count(*) FILTER (WHERE status='PENDING_APPROVAL') AS pending_approval,
                count(*) FILTER (WHERE status='PENDING_APPROVAL' AND created_at < now() - interval '30 minutes') AS pending_approval_overdue,
                count(*) FILTER (WHERE status='SUBMITTED' AND created_at < now() - interval '15 minutes') AS submitted_overdue,
                count(*) FILTER (WHERE status='FAILED') AS failed
                FROM public.refund_requests`),
            queueMetrics.collect(),
        ]);
        const workers = Object.fromEntries(workerNames.map((name, index) => [name, heartbeats[index] === "ready"]));
        const row = refundResult.rows[0];
        const refunds = {
            PENDING_APPROVAL: row.pending_approval,
            PENDING_APPROVAL_OVERDUE: row.pending_approval_overdue,
            SUBMITTED_OVERDUE: row.submitted_overdue,
            FAILED: row.failed,
        };
        return res.type("text/plain; version=0.0.4; charset=utf-8").send(metrics.render({ workers, refunds, queues }));
    } catch {
        return res.status(503).type("text/plain").send("Metrics dependency unavailable.\n");
    }
});
app.use((req, res) => {
    return res.status(404).json({
        message: "Route not found",
        requestId: req.requestId,
    });
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.code === "LIMIT_FILE_SIZE") return res.status(413).json({ message: "Each image must be 5 MB or smaller." });
    if (error.name === "MulterError" || error.message === "Only image files are allowed") {
        return res.status(400).json({ message: "Upload up to five image files." });
    }
    if (error.type === "entity.parse.failed") {
        return res.status(400).json({ message: "Send a valid JSON request body." });
    }
    console.error(JSON.stringify({
        type: "api_error",
        requestId: req.requestId,
        error: error.name,
    }));
    return res.status(500).json({ message: "Internal server error", requestId: req.requestId });
});

module.exports = app;
