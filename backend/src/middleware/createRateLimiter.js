const { rateLimit } = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");
const redisClient = require("../config/redis");

function createRateLimiter({ prefix, limit, windowMs, message, skip }) {
    return rateLimit({
        windowMs,
        limit,
        ...(skip ? { skip } : {}),
        standardHeaders: "draft-8",
        legacyHeaders: false,

        store: new RedisStore({
            sendCommand: (...args) => redisClient.sendCommand(args),
            prefix: `parkshare:rl:${prefix}:`,
        }),

        message: {
            message,
        },
        handler: (req, res) => res.status(429).json({
            message,
            requestId: req.requestId,
        }),
    });
}

module.exports = createRateLimiter;
