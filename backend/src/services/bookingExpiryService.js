const db = require("../config/db");

const expirePendingBookings = async () => {
    const result = await db.query(
            `UPDATE bookings
             SET status = 'EXPIRED'
             WHERE status = 'PENDING_PAYMENT'
               AND expires_at <= CURRENT_TIMESTAMP
             RETURNING id`
        );

    return result.rowCount;
};

module.exports = expirePendingBookings;
