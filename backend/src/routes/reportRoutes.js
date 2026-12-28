const express = require("express");
const authenticate = require("../middleware/authMiddleware");

const {
    createReport
} = require("../controllers/reportController");

const router = express.Router();

// Authenticated users can report the other booking participant
router.post("/", authenticate, createReport);

module.exports = router;