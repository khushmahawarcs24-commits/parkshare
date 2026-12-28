
const express = require("express");
const authenticate = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");

const {
    getAllPayouts,
    updatePayoutStatus,
    getPendingParkings,
    getAdminOverview,
    getAllUsers,
    getAllParkings,
    getAllBookings,
    getAllReports,
    getReportById,
    reviewReport,
    getPendingSuspensions,
    reviewSuspension
} = require("../controllers/adminController");

const { approveParking, rejectParking, userDetails, setAccountStatus, setListingStatus, bookingDetails, monitorPayments, getListingReports, reviewListingReport } =
    require("../controllers/adminOperationsController");
const { getAnalytics } = require("../controllers/adminAnalyticsController");

const router = express.Router();
router.use(authenticate, authorizeRoles("admin"));
router.get("/analytics", getAnalytics);
router.get("/users/:id", userDetails);
router.patch("/users/:id/status", setAccountStatus);
router.patch("/parkings/:id/status", setListingStatus);
router.get("/bookings/:id", bookingDetails);
router.get("/payments", monitorPayments);
router.patch("/payments/:id/refund", require("../controllers/refundReview"));
router.get("/listing-reports", getListingReports);
router.patch("/listing-reports/:id/review", reviewListingReport);

// Existing payout routes
router.get(
    "/payouts",
    getAllPayouts
);

router.patch(
    "/payouts/:id/status",
    updatePayoutStatus
);

// Parking approval queue
router.get(
    "/parkings/pending",
    getPendingParkings
);

router.patch(
    "/parkings/:id/approve",
    approveParking
);

router.patch(
    "/parkings/:id/reject",
    rejectParking
);
router.get("/overview", getAdminOverview);
router.get(
    "/users",
    getAllUsers
);

router.get(
    "/parkings",
    getAllParkings
);

router.get(
    "/bookings",
    getAllBookings
);

// User Reporting & Moderation

router.get(
    "/reports",
    getAllReports
);

router.get(
    "/reports/:id",
    getReportById
);

router.patch(
    "/reports/:id/review",
    reviewReport
);

router.get(
    "/suspensions/pending",
    getPendingSuspensions
);

router.patch(
    "/suspensions/:id/review",
    reviewSuspension
);

module.exports = router;
