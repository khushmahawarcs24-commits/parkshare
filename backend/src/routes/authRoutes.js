
const express = require("express");
const authenticate = require("../middleware/authMiddleware");
const loginRateLimiter = require("../middleware/loginRateLimiter");
const {
    register,
    verifyAccount,
    login,
    refreshAccessToken,
    logout,
    resendOTP,
    resetPassword,
    requestPasswordReset,
    changePassword
} = require("../controllers/authController");
const {
    registerLimiter,
    resendOtpLimiter,
    forgotPasswordLimiter,
    verifyAccountLimiter,
    resetPasswordLimiter,
} = require("../middleware/authRateLimiters");
const router = express.Router();

router.post("/register", registerLimiter, register);
router.post("/verify-account", verifyAccountLimiter, verifyAccount);
router.post("/refresh", refreshAccessToken);
router.post("/login", loginRateLimiter, login);
router.post("/logout", logout);
router.post("/resend-otp", resendOtpLimiter, resendOTP);
router.post("/forgot-password", forgotPasswordLimiter, requestPasswordReset);
router.post("/reset-password", resetPasswordLimiter, resetPassword);
router.post("/change-password", authenticate, changePassword);
module.exports = router;
