const db = require("../config/db");
const { parkingTimeZone } = require("./bookingPass");

async function sendBookingReminders() {
    const { rowCount } = await db.query(
            `WITH upcoming AS (
                SELECT b.id, b.seeker_id, b.date, b.start_time, p.owner_id, COALESCE(b.listing_snapshot->>'title',p.title) AS title
                FROM bookings b JOIN parking_spaces p ON p.id = b.parking_space_id
                WHERE b.status = 'CONFIRMED'
                  AND b.date BETWEEN (NOW() AT TIME ZONE $1)::date AND (NOW() AT TIME ZONE $1)::date + 1
                  AND (b.date + b.start_time) AT TIME ZONE $1 > NOW()
                  AND (b.date + b.start_time) AT TIME ZONE $1 <= NOW() + interval '1 hour'
             )
             INSERT INTO notifications (user_id,type,title,message,booking_id,event_key)
             SELECT recipient.user_id, recipient.kind, recipient.heading,
                    format('Booking #%s at %s starts at %s on %s.', b.id, b.title,
                           to_char(b.date + b.start_time, 'HH24:MI'), b.date),
                    b.id, 'booking:' || b.id || ':reminder'
             FROM upcoming b CROSS JOIN LATERAL (VALUES
                 (b.seeker_id,'BOOKING_REMINDER','Your parking starts soon'),
                 (b.owner_id,'CUSTOMER_ARRIVAL_REMINDER','Upcoming customer arrival')
             ) AS recipient(user_id,kind,heading)
             ON CONFLICT (user_id,event_key) DO NOTHING`,
            [parkingTimeZone]
        );
    return rowCount;
}

module.exports = sendBookingReminders;
