


const db = require("../config/db");

const ALLOWED_CATEGORIES = [
    "MISBEHAVIOUR",
    "PAYMENT_FRAUD",
    "FAKE_LISTING",
    "PROPERTY_DAMAGE",
    "PARKING_RULES_VIOLATION",
    "OVERSTAYING",
    "THREATS_OR_HARASSMENT",
    "OTHER"
];

const createReport = async (req, res) => {

    try {
        const reporterId = Number(req.user.userId);

if (!Number.isInteger(reporterId) || reporterId <= 0) {
    return res.status(401).json({
        message: "Invalid authenticated user"
    });
}

        const {
            reportedUserId,
            bookingId,
            category,
            description,
            evidenceUrls = []
        } = req.body;

        // Validate required fields
        if (!reportedUserId || !bookingId || !category || !description) {
            return res.status(400).json({
                message: "Reported user, booking, category and description are required"
            });
        }

        const targetUserId = Number(reportedUserId);
        const targetBookingId = Number(bookingId);

        if (
            !Number.isInteger(targetUserId) ||
            targetUserId <= 0 ||
            !Number.isInteger(targetBookingId) ||
            targetBookingId <= 0
        ) {
            return res.status(400).json({
                message: "Invalid user ID or booking ID"
            });
        }

        if (targetUserId === reporterId) {
            return res.status(400).json({
                message: "You cannot report yourself"
            });
        }

        if (!ALLOWED_CATEGORIES.includes(category)) {
            return res.status(400).json({
                message: "Invalid report category"
            });
        }

        if (
            typeof description !== "string" ||
            description.trim().length < 10 ||
            description.trim().length > 2000
        ) {
            return res.status(400).json({
                message: "Description must be between 10 and 2000 characters"
            });
        }

        // Validate evidence URLs
        if (
            !Array.isArray(evidenceUrls) ||
            evidenceUrls.length > 5 ||
            evidenceUrls.some(url => {
                if (typeof url !== "string") return true;

                try {
                    return new URL(url).protocol !== "https:";
                } catch {
                    return true;
                }
            })
        ) {
            return res.status(400).json({
                message: "Evidence must contain up to 5 valid HTTPS URLs"
            });
        }

        // Verify that reporter and reported user are actual
        // participants in the same booking.
        const bookingResult = await db.query(
            `SELECT
                b.id,
                b.seeker_id,
                ps.owner_id
             FROM bookings b
             JOIN parking_spaces ps
                ON ps.id = b.parking_space_id
             WHERE b.id = $1
               AND b.status IN (
                    'CONFIRMED',
                    'ACTIVE',
                    'COMPLETED',
                    'NO_SHOW',
                    'CANCELLED'
               )`,
            [targetBookingId]
        );

        if (bookingResult.rows.length === 0) {
            return res.status(404).json({
                message: "Eligible booking not found"
            });
        }

        const booking = bookingResult.rows[0];

        const isSeeker = Number(booking.seeker_id) === reporterId;
        const isOwner = Number(booking.owner_id) === reporterId;

        if (!isSeeker && !isOwner) {
            return res.status(403).json({
                message: "You are not a participant in this booking"
            });
        }

        const otherParticipantId = isSeeker
            ? Number(booking.owner_id)
            : Number(booking.seeker_id);

        if (targetUserId !== otherParticipantId) {
            return res.status(400).json({
                message: "You can only report the other participant of this booking"
            });
        }

        // Create report
        const result = await db.query(
            `INSERT INTO user_reports (
                reporter_id,
                reported_user_id,
                booking_id,
                category,
                description,
                evidence_urls
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING
                id,
                reporter_id,
                reported_user_id,
                booking_id,
                category,
                description,
                evidence_urls,
                status,
                created_at`,
            [
                reporterId,
                targetUserId,
                targetBookingId,
                category,
                description.trim(),
                evidenceUrls
            ]
        );

        return res.status(201).json({
            message: "Report submitted successfully. It will be reviewed by the admin.",
            report: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                message: "You have already reported this user for this booking"
            });
        }

        console.error("Create report error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
};

module.exports = {
    createReport
};
