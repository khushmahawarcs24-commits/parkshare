const { transaction, bookingHandler, bookingError } = require("../services/bookingTransaction");
const { reserveRefund, submitReservedRefund } = require("../services/refundService");
const { positiveId } = require("../services/parkingValidation");

module.exports = bookingHandler(async (req,res) => {
    const {action, notes} = req.body;
    if (!positiveId(req.params.id) || !["approve","reject","retry"].includes(action) ||
        typeof notes !== "string" || !notes.trim() || notes.length>500)
        throw bookingError(400,"Choose a decision and provide a reason (1-500 characters).");
    const payment = await transaction(async client => {
        const {rows:[booking]} = await client.query(
            "SELECT b.* FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE p.id=$1 FOR UPDATE OF b",[req.params.id]);
        if (!booking || !["CANCELLED","EXPIRED","PAYMENT_FAILED","NO_SHOW"].includes(booking.status))
            throw bookingError(409,"Check booking status before refunding.");
        const {rows:[p]} = await client.query("SELECT * FROM payments WHERE id=$1 FOR UPDATE",[req.params.id]);
        const {rows:[record]} = await client.query("SELECT * FROM refund_requests WHERE payment_id=$1 FOR UPDATE",[p.id]);
        if (p.status!=="SUCCESS" || (action==="retry" ? p.refund_status!=="FAILED" :
            record?.status!=="PENDING_APPROVAL" || p.refund_status!=="NOT_REQUESTED"))
            throw bookingError(409,"This decision is no longer available.");
        if (record) await client.query(
            "UPDATE refund_requests SET status=$2,reviewed_by=$3,admin_notes=$4,reviewed_at=now() WHERE payment_id=$1",
            [p.id,action==="reject"?"REJECTED":"APPROVED",req.user.userId,notes.trim()]);
        await client.query(
            "INSERT INTO admin_action_logs(admin_id,target_user_id,action,metadata) VALUES ($1,$2,$3,$4)",
            [req.user.userId,booking.seeker_id,"REFUND_"+action.toUpperCase(),JSON.stringify({paymentId:p.id,notes})]);
        if (action==="reject") {
            // A reviewed no-show is either refunded or credited, never both.
            if (booking.status==="NO_SHOW") {
                const credited=await client.query(
                    `INSERT INTO wallet_settlements(owner_id,booking_id,gross_amount,platform_fee,owner_earning,status)
                     SELECT ps.owner_id,$1,$2::numeric,round($2::numeric*c.value::numeric,2),
                            $2::numeric-round($2::numeric*c.value::numeric,2),'pending'
                     FROM parking_spaces ps CROSS JOIN platform_config c
                     WHERE ps.id=$3 AND c.key='commission_rate' AND c.value::numeric BETWEEN 0 AND 1
                     ON CONFLICT (booking_id) DO NOTHING`,[booking.id,p.amount,booking.parking_space_id]);
                if (!credited.rowCount) throw bookingError(409,"Review the no-show settlement and commission settings.");
            }
            await client.query("INSERT INTO notifications(user_id,type,title,message,booking_id) VALUES ($1,'REFUND_REJECTED','Refund declined',$2,$3)",
                [booking.seeker_id,"Refund declined for booking #"+booking.id+". Contact support for review.",booking.id]);
            return null;
        }
        return reserveRefund(client,p);
    });
    if (payment) await submitReservedRefund(payment).catch(()=>console.warn("Refund queued for reconciliation",payment.id));
    res.json({message:payment?"Refund decision saved. Check payment status for settlement.":"Refund declined."});
});
