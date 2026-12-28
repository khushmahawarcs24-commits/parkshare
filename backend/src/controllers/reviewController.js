const db = require("../config/db");

const createReview = async (req, res) => {
    try {
        const seekerId = req.user.userId;
        const { bookingId, rating, comment } = req.body;

        if (!bookingId || !rating) {
            return res.status(400).json({
                message: "Booking ID and rating are required"
            });
        }

        if (rating < 1 || rating > 5) {
            return res.status(400).json({
                message: "Rating must be between 1 and 5"
            });
        }

        const bookingResult = await db.query(
            `SELECT
                b.id,
                b.seeker_id,
                b.parking_space_id,
                b.status
             FROM bookings b
             WHERE b.id = $1
               AND b.seeker_id = $2`,
            [bookingId, seekerId]
        );

        if (bookingResult.rows.length === 0) {
            return res.status(404).json({
                message: "Booking not found"
            });
        }

        const booking = bookingResult.rows[0];

        if (booking.status !== "COMPLETED") {
            return res.status(400).json({
                message: "Review can only be added after checkout"
            });
        }

        const existingReview = await db.query(
            `SELECT id
             FROM reviews
             WHERE booking_id = $1
               AND seeker_id = $2`,
            [bookingId, seekerId]
        );

        if (existingReview.rows.length > 0) {
            return res.status(409).json({
                message: "You have already reviewed this booking"
            });
        }

        const result = await db.query(
            `INSERT INTO reviews
                (booking_id, seeker_id, parking_space_id, rating, comment)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [
                bookingId,
                seekerId,
                booking.parking_space_id,
                rating,
                comment || null
            ]
        );


        // Update owner's average rating
await db.query(
    `UPDATE users
     SET rating_avg = (
         SELECT COALESCE(AVG(r.rating), 0)
         FROM reviews r
         WHERE r.parking_space_id = $1
     )
     WHERE id = (
         SELECT owner_id
         FROM parking_spaces
         WHERE id = $1
     )`,
    [booking.parking_space_id]
);




        res.status(201).json({
            message: "Review added successfully",
            review: result.rows[0]
        });

    } catch (error) {
        console.error("Create review error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};


const getParkingReviews = async (req, res) => {
    try {
        const parkingId = req.params.parkingId;

        const result = await db.query(
            `SELECT
                r.id,
                r.rating,
                r.comment,
                r.created_at,
                u.name AS reviewer_name
             FROM reviews r
             JOIN users u ON r.seeker_id = u.id
             WHERE r.parking_space_id = $1 AND EXISTS (
                SELECT 1 FROM parking_spaces p JOIN users owner ON owner.id=p.owner_id
                WHERE p.id=r.parking_space_id AND p.archived_at IS NULL AND p.admin_deactivated_at IS NULL
                  AND p.approval_status='APPROVED' AND p.is_available AND owner.account_status='ACTIVE')
             ORDER BY r.created_at DESC`,
            [parkingId]
        );

        res.status(200).json({
            reviews: result.rows
        });

    } catch (error) {
        console.error("Get parking reviews error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};


module.exports = {
    createReview,
    getParkingReviews
};