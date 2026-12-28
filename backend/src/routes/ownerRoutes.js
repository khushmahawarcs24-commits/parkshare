
const express = require("express");
const authenticate = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");

const {
    getOwnerEarnings,
    requestWithdrawal,
    getPayoutHistory
} = require("../controllers/ownerController");

const router = express.Router();

router.get(
    "/earnings",
    authenticate,
    authorizeRoles("owner", "both"),
    getOwnerEarnings
);

router.post(
    "/payouts/withdraw",
    authenticate,
    authorizeRoles("owner", "both"),
    requestWithdrawal
);

router.get(
    "/payouts/history",
    authenticate,
    authorizeRoles("owner", "both"),
    getPayoutHistory
);

module.exports = router;
