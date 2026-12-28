const createRateLimiter = require("./createRateLimiter");

module.exports = createRateLimiter({
    prefix: "login",
    limit: 5,
    windowMs: 15 * 60 * 1000,
    message: "Too many login attempts. Please try again later.",
});