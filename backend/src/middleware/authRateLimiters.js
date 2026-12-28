const createRateLimiter = require("./createRateLimiter");

const registerLimiter = createRateLimiter({
    prefix: "register",
    limit: 5,
    windowMs: 60 * 60 * 1000,
    message: "Too many registration attempts. Please try again later.",
});

const resendOtpLimiter = createRateLimiter({
    prefix: "otp-resend",
    limit: 3,
    windowMs: 15 * 60 * 1000,
    message: "Too many OTP requests. Please try again later.",
});

const forgotPasswordLimiter = createRateLimiter({
    prefix: "forgot-password",
    limit: 3,
    windowMs: 60 * 60 * 1000,
    message: "Too many password reset requests. Please try again later.",
});

const verifyAccountLimiter = createRateLimiter({
    prefix: "verify-account",
    limit: 10,
    windowMs: 15 * 60 * 1000,
    message: "Too many verification attempts. Please try again later.",
});

const resetPasswordLimiter = createRateLimiter({
    prefix: "reset-password",
    limit: 10,
    windowMs: 15 * 60 * 1000,
    message: "Too many password reset attempts. Please try again later.",
});

module.exports = {
    registerLimiter,
    resendOtpLimiter,
    forgotPasswordLimiter,
    verifyAccountLimiter,
    resetPasswordLimiter,
};