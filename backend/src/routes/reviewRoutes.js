const express = require("express");

const {
    createReview,
    getParkingReviews
} = require("../controllers/reviewController");

const authenticate = require("../middleware/authMiddleware");

const router = express.Router();

router.post("/", authenticate, createReview);

router.get(
    "/parking/:parkingId",
    getParkingReviews
);

module.exports = router;