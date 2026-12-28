const createRateLimiter = require("./createRateLimiter");
const positiveIntegerFromEnv = require("../config/positiveIntegerEnv");

module.exports = createRateLimiter({
    prefix: "api",
    limit: positiveIntegerFromEnv("API_RATE_LIMIT_MAX", 300),
    windowMs: positiveIntegerFromEnv("API_RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000),
    message: "Too many API requests. Please wait and try again.",
    skip: req => {
        const requestPath = req.originalUrl.split("?")[0];
        return req.method === "OPTIONS" || requestPath === "/api/payments/webhook";
    },
});
