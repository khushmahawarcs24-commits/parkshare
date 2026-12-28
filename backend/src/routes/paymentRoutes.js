const express = require("express");
const authenticate = require("../middleware/authMiddleware");
const { createPayment, verifyPayment, razorpayWebhook, paymentHistory, recordFailedAttempt } = require("../controllers/paymentController");

const router = express.Router();
router.post("/webhook", razorpayWebhook);
router.post("/:id/reconcile", authenticate, require("../controllers/paymentController").reconcileOrder);
router.get("/:id/history", authenticate, paymentHistory);
router.post("/:id/create", authenticate, createPayment);
router.post("/:id/verify", authenticate, verifyPayment);
router.post("/:id/attempt", authenticate, recordFailedAttempt);
module.exports = router;
