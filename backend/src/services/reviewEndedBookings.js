const { transaction } = require("./bookingTransaction");
const { parkingTimeZone } = require("./bookingPass");
const { notifyBooking } = require("./notificationService");

module.exports = function reviewEndedBookings() {
    return transaction(async client => {
        const {rows} = await client.query(
            `SELECT b.id,b.status,b.seeker_id,p.owner_id,b.parking_space_id
             FROM bookings b JOIN parking_spaces p ON p.id=b.parking_space_id
             WHERE b.status IN ('CONFIRMED','ACTIVE')
             AND (b.date+b.end_time) AT TIME ZONE $1 <= now()
             AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id=p.owner_id
                AND n.event_key='booking:'||b.id||':end-review')
             ORDER BY b.id LIMIT 50 FOR UPDATE OF b SKIP LOCKED`,[parkingTimeZone]);
        for (const b of rows) {
            const absent = b.status==="CONFIRMED";
            if (absent) {
                await client.query("UPDATE bookings SET status='NO_SHOW' WHERE id=$1",[b.id]);
                await client.query(
                    `INSERT INTO refund_requests(booking_id,payment_id,amount,reason)
                     SELECT booking_id,id,amount,'No check-in recorded. Review before refund.'
                     FROM payments WHERE booking_id=$1 AND status='SUCCESS' AND refund_status='NOT_REQUESTED'
                     ON CONFLICT(payment_id) DO NOTHING`,[b.id]);
            }
            const title = absent ? "No check-in recorded" : "Vehicle exit overdue";
            const message = "Booking #"+b.id+(absent ? " ended without check-in. Payment needs review." :
                " ended. Please confirm physical exit before checkout.");
            await notifyBooking(client,b.id,"end-review",[b.seeker_id,b.owner_id].map(id=>
                [id,absent?"NO_SHOW":"OVERDUE",title,message]));
            if (!absent) {
                await client.query(
                    `INSERT INTO notifications(user_id,type,title,message,booking_id,event_key)
                     SELECT seeker_id,'ARRIVAL_DELAY','Check availability with owner',
                        'A previous checkout is overdue. Contact the owner before arrival.',id,'delay:'||id
                     FROM bookings WHERE parking_space_id=$1 AND status='CONFIRMED'
                     AND (date+start_time) AT TIME ZONE $2 BETWEEN now()-interval '1 hour' AND now()+interval '1 hour'
                     ON CONFLICT(user_id,event_key) DO NOTHING`,[b.parking_space_id,parkingTimeZone]);
            }
        }
        return rows.length;
    });
};
