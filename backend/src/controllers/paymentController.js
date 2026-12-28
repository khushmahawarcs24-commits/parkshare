const { createHmac } = require("node:crypto");
const db = require("../config/db");
const razorpay = require("../config/razorpay");
const { transaction, bookingHandler, bookingError } = require("../services/bookingTransaction");
const { equalHex } = require("../services/bookingPass");
const { positiveId } = require("../services/parkingValidation");
const { reserveRefund, applyRefund, submitReservedRefund } = require("../services/refundService");
const { notifyBooking } = require("../services/notificationService");

const paise = amount => Math.round(Number(amount) * 100);
const digest = (secret, value) => createHmac("sha256", secret).update(value).digest("hex");
const providerId = (id, prefix) => typeof id === "string" && id.startsWith(prefix) && /^[a-zA-Z0-9_]{5,80}$/.test(id);

async function lockBooking(client, id, seeker) {
    const { rows: [booking] } = await client.query(
        `SELECT b.*, ps.owner_id, b.expires_at IS NOT NULL AND b.expires_at <= clock_timestamp() AS expired
         FROM bookings b JOIN parking_spaces ps ON ps.id = b.parking_space_id
         WHERE b.id = $1 AND ($2::int IS NULL OR b.seeker_id = $2) FOR UPDATE OF b`, [id, seeker]
    );
    if (!booking) throw bookingError(404, "Booking not found.");
    return booking;
}

const createPayment = bookingHandler(async (req, res) => {
    if (!positiveId(req.params.id)) throw bookingError(400, "Invalid booking ID.");
    const { key_id } = razorpay.testCredentials();
    // Record intent before the network call. Retries only look up the original receipt.
    const plan = await transaction(async client => {
        const booking = await lockBooking(client,req.params.id,req.user.userId);
        if (booking.status!=="PENDING_PAYMENT" || booking.expired)
            throw bookingError(409,"The booking is no longer awaiting payment.");
        const {rows:[previous]}=await client.query(
            "SELECT * FROM payments WHERE booking_id=$1 AND razorpay_order_id IS NOT NULL ORDER BY id DESC LIMIT 1",[booking.id]);
        if (previous) return {payment:previous};
        if (!booking.order_started_at)
            await client.query("UPDATE bookings SET order_started_at=clock_timestamp() WHERE id=$1",[booking.id]);
        return {booking};
    });
    let result = {payment:plan.payment,created:false};
    if (plan.booking) {
        const b=plan.booking;
        const receipt=("parkshare-"+(b.pass_nonce || "booking-"+b.id)).slice(0,40);
        let order;
        if (b.order_started_at) {
            const from=Math.floor(new Date(b.order_started_at).getTime()/1000)-120;
            for (let skip=0; skip<500; skip+=100) {
                const page=await razorpay.request("/orders?from="+from+"&count=100&skip="+skip);
                order=page.items?.find(candidate=>candidate.receipt===receipt);
                if (order || page.items?.length<100) break;
            }
            if (!order) throw bookingError(409,"Order confirmation pending. Retry to check again. If the hold expires, make a fresh reservation.");
        } else {
            order=await razorpay.request("/orders",{method:"POST",body:{amount:paise(b.amount),currency:"INR",receipt}});
        }
        if (!providerId(order.id,"order_") || order.amount!==paise(b.amount) || order.currency!=="INR" || order.receipt!==receipt)
            throw bookingError(502,"Razorpay returned an unexpected order.");
        result=await transaction(async client=>{
            const current=await lockBooking(client,b.id,req.user.userId);
            if (current.status!=="PENDING_PAYMENT" || current.expired)
                throw bookingError(409,"The reservation has ended.");
            const {rows:[payment]}=await client.query(
                `INSERT INTO payments(booking_id,amount,status,payment_method,razorpay_order_id)
                 VALUES ($1,$2,'PENDING','RAZORPAY',$3)
                 ON CONFLICT(razorpay_order_id) DO UPDATE SET razorpay_order_id=EXCLUDED.razorpay_order_id
                 WHERE payments.booking_id=EXCLUDED.booking_id RETURNING *`,[b.id,b.amount,order.id]);
            if (!payment) throw bookingError(409,"Order association needs review.");
            return {payment,created:true};
        });
    }
    return res.status(result.created ? 201 : 200).json({
        payment: { id: result.payment.id, status: result.payment.status, amount: result.payment.amount },
        razorpay: { keyId: key_id, orderId: result.payment.razorpay_order_id, amount: paise(result.payment.amount), currency: "INR" }
    });
});

async function recordAttempt(client, payment, id, status) {
    await client.query(
        `INSERT INTO razorpay_payment_attempts (provider_payment_id,payment_id,status) VALUES ($1,$2,$3)
         ON CONFLICT (provider_payment_id) DO UPDATE SET status = EXCLUDED.status
         WHERE razorpay_payment_attempts.payment_id = EXCLUDED.payment_id AND razorpay_payment_attempts.status <> 'CAPTURED'`,
        [id, payment.id, status]
    );
}

async function applyPayment(client, booking, payment, entity, captured) {
    if (!providerId(entity.id, "pay_") || entity.order_id !== payment.razorpay_order_id ||
        entity.amount !== paise(payment.amount) || entity.currency !== "INR") {
        throw bookingError(400, "Payment details do not match the booking order.");
    }
    if (captured && entity.status !== "captured" || !captured && entity.status !== "failed") {
        throw bookingError(409, "Razorpay has not confirmed that payment state.");
    }
    await recordAttempt(client, payment, entity.id, captured ? "CAPTURED" : "FAILED");
    if (["SUCCESS", "REFUNDED"].includes(payment.status)) {
        if (captured && payment.razorpay_payment_id !== entity.id) {
            throw bookingError(409, "This order already has a different captured payment.");
        }
        return { booking, payment };
    }
    if (!captured) {
        const { rows: [failed] } = await client.query(
            "UPDATE payments SET status = 'FAILED', razorpay_payment_id = $2 WHERE id = $1 RETURNING *", [payment.id, entity.id]
        );
        await notifyBooking(client, booking.id, `payment-failed:${entity.id}`, [
            [booking.seeker_id, "PAYMENT_FAILURE", "Payment unsuccessful", `Payment for booking #${booking.id} failed. Retry while the booking hold is active.`]
        ]);
        return { booking, payment: failed };
    }

    const { rows: [paid] } = await client.query(
        `UPDATE payments SET status = 'SUCCESS', razorpay_payment_id = $2,
            transaction_id = $2, captured_at = NOW() WHERE id = $1 RETURNING *`, [payment.id, entity.id]
    );
    if (booking.extension_of && booking.status==="PENDING_PAYMENT" && !booking.expired) {
        const extended=await client.query(
            `UPDATE bookings SET end_time=$2,amount=amount+$3::numeric
             WHERE id=$1 AND status='ACTIVE' AND end_time=$4 AND seeker_id=$5 AND parking_space_id=$6
             AND (date+end_time) AT TIME ZONE $7 > clock_timestamp() RETURNING id`,
            [booking.extension_of,booking.end_time,paid.amount,booking.start_time,booking.seeker_id,booking.parking_space_id,
                require("../services/bookingPass").parkingTimeZone]);
        if (extended.rowCount) {
            await client.query("UPDATE bookings SET status='EXTENSION_PAID' WHERE id=$1",[booking.id]);
            await notifyBooking(client,booking.id,"extension",[booking.seeker_id,booking.owner_id].map(id=>
                [id,"BOOKING_EXTENDED","Parking extended","Booking #"+booking.extension_of+" extended until "+booking.end_time+"."]));
            return {booking:{...booking,status:"EXTENSION_PAID"},payment:paid};
        }
        booking.expired=true; // Checkout won the race. Refund through normal late-capture handling.
    }
    if (booking.status === "PENDING_PAYMENT" && !booking.expired) {
        const { rows: [confirmed] } = await client.query(
            `UPDATE bookings SET status = 'CONFIRMED', pass_nonce = COALESCE(pass_nonce, gen_random_uuid())
             WHERE id = $1 RETURNING *`, [booking.id]
        );
        await notifyBooking(client, booking.id, "confirmed", [
            [booking.seeker_id, "BOOKING_CONFIRMED", "Booking confirmed", `Your digital pass for booking #${booking.id} is ready.`]
        ]);
        await notifyBooking(client, booking.id, "payment-success", [
            [booking.seeker_id, "PAYMENT_SUCCESS", "Payment successful", `Payment for booking #${booking.id} was verified.`],
            [booking.owner_id, "PAYMENT_CONFIRMATION", "Booking payment confirmed", `Payment for booking #${booking.id} was verified.`]
        ]);
        return { booking: { ...booking, ...confirmed }, payment: paid };
    }

    if (!["PENDING_PAYMENT", "EXPIRED", "CANCELLED", "PAYMENT_FAILED"].includes(booking.status)) {
        throw bookingError(409, "This reservation cannot accept another captured payment.");
    }
    if (booking.status === "PENDING_PAYMENT") {
        await client.query("UPDATE bookings SET status = 'EXPIRED' WHERE id = $1", [booking.id]);
        booking.status = "EXPIRED";
    }
    const reserved = await reserveRefund(client, paid);
    await notifyBooking(client, booking.id, "late-capture", [[booking.seeker_id, "PAYMENT_SUCCESS", "Late payment received",
        `Payment for booking #${booking.id} arrived after the reservation ended. A refund was requested.`]]);
    return { booking, payment: reserved, refund: reserved };
}

async function complete(result) {
    if (result?.refund) await submitReservedRefund(result.refund).catch(() => {});
}

const verifyPayment = bookingHandler(async (req, res) => {
    const bookingId = req.params.id;
    const { razorpay_order_id: order, razorpay_payment_id: id, razorpay_signature: signature } = req.body;
    if (!positiveId(bookingId) || !providerId(order, "order_") || !providerId(id, "pay_")) {
        throw bookingError(400, "Valid Razorpay order and payment IDs are required.");
    }
    const { rows: [known] } = await db.query(
        `SELECT p.razorpay_order_id FROM payments p JOIN bookings b ON b.id = p.booking_id
         WHERE b.id = $1 AND b.seeker_id = $2 AND p.razorpay_order_id = $3`, [bookingId, req.user.userId, order]
    );
    if (!known) throw bookingError(404, "Payment order not found for this reservation.");
    const { key_secret } = razorpay.testCredentials();
    if (!equalHex(signature, digest(key_secret, `${known.razorpay_order_id}|${id}`))) {
        throw bookingError(400, "Invalid Razorpay payment signature.");
    }
    const providerPayment = await razorpay.request(`/payments/${encodeURIComponent(id)}`);
    if (providerPayment.id !== id) throw bookingError(502, "Razorpay returned an unexpected payment.");
    if (providerPayment.status === "authorized") return res.status(202).json({ message: "Payment is authorized and awaiting capture." });
    const result = await transaction(async client => {
        const booking = await lockBooking(client, bookingId, req.user.userId);
        const { rows: [payment] } = await client.query(
            "SELECT * FROM payments WHERE booking_id = $1 AND razorpay_order_id = $2 FOR UPDATE", [booking.id, order]
        );
        if (!payment) throw bookingError(404, "Payment record not found.");
        return applyPayment(client, booking, payment, providerPayment, providerPayment.status === "captured");
    });
    await complete(result);
    return res.json({ booking: { id: result.booking.id, status: result.booking.status }, payment: { status: result.payment.status } });
});

const razorpayWebhook = bookingHandler(async (req, res) => {
    razorpay.testCredentials();
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const eventId = req.get("x-razorpay-event-id");
    if (!secret) throw bookingError(503, "Configure the Razorpay webhook secret.");
    if (!Buffer.isBuffer(req.rawBody) || !equalHex(req.get("x-razorpay-signature"), digest(secret, req.rawBody))) {
        throw bookingError(400, "Invalid Razorpay webhook signature.");
    }
    if (!eventId || eventId.length > 200) throw bookingError(400, "Missing or invalid Razorpay event ID.");
    const event = req.body.event;
    const isRefund = ["refund.processed", "refund.failed", "refund.created"].includes(event);
    const entity = isRefund ? req.body.payload?.refund?.entity : req.body.payload?.payment?.entity;
    if (!isRefund && !["payment.captured","payment.failed"].includes(event)) return res.json({ received: true });
    if (!entity?.id) throw bookingError(400, "Razorpay event data is incomplete.");

    const result = await transaction(async client => {
        const { rowCount } = await client.query(
            "INSERT INTO razorpay_webhook_events(event_id) VALUES ($1) ON CONFLICT DO NOTHING", [eventId]
        );
        if (!rowCount) return null;
        const { rows: [known] } = isRefund
            ? await client.query("SELECT id, booking_id FROM payments WHERE razorpay_payment_id = $1 AND status IN ('SUCCESS','REFUNDED')",
                [entity.payment_id])
            : await client.query("SELECT id, booking_id FROM payments WHERE razorpay_order_id = $1", [entity.order_id]);
        if (!known) throw bookingError(503,"Payment association pending. Retry this event.");
        const booking = await lockBooking(client, known.booking_id, null);
        const { rows: [payment] } = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [known.id]);
        if (isRefund) {
            await applyRefund(client, payment, { ...entity, status: { "refund.processed":"processed", "refund.failed":"failed",
                "refund.created":"pending" }[event] });
            return null;
        }
        return applyPayment(client, booking, payment, entity, event === "payment.captured");
    });
    await complete(result);
    return res.json({ received: true });
});

const recordFailedAttempt = bookingHandler(async (req, res) => {
    const bookingId = req.params.id;
    const { paymentId } = req.body;
    if (!positiveId(bookingId) || !providerId(paymentId, "pay_")) throw bookingError(400, "Invalid payment attempt.");
    const { rows: [known] } = await db.query(
        `SELECT p.id, p.razorpay_order_id FROM payments p JOIN bookings b ON b.id = p.booking_id
         WHERE b.id = $1 AND b.seeker_id = $2 AND p.razorpay_order_id IS NOT NULL ORDER BY p.id DESC LIMIT 1`,
        [bookingId, req.user.userId]
    );
    if (!known) throw bookingError(404, "Payment order not found.");
    const entity = await razorpay.request(`/payments/${encodeURIComponent(paymentId)}`);
    if (entity.id !== paymentId || entity.order_id !== known.razorpay_order_id) throw bookingError(400, "Payment attempt does not match this order.");
    if (entity.status !== "failed") return res.status(202).json({ message: "Payment status has not been reported as failed." });
    await transaction(async client => {
        const booking = await lockBooking(client, bookingId, req.user.userId);
        const { rows: [payment] } = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [known.id]);
        if (!payment) throw bookingError(404, "Payment record not found.");
        await applyPayment(client, booking, payment, entity, false);
    });
    res.json({ message: "Failed payment recorded." });
});

const paymentHistory = bookingHandler(async (req, res) => {
    if (!positiveId(req.params.id)) throw bookingError(400, "Invalid booking ID.");
    const { rows: [booking] } = await db.query("SELECT id FROM bookings WHERE id = $1 AND seeker_id = $2",
        [req.params.id, req.user.userId]);
    if (!booking) throw bookingError(404, "Booking not found.");
    const { rows: payments } = await db.query(
        `SELECT p.id, p.amount, p.currency, p.status, p.refund_status, p.razorpay_order_id, p.razorpay_payment_id,
                p.created_at, COALESCE((SELECT json_agg(a ORDER BY a.recorded_at DESC)
                  FROM razorpay_payment_attempts a WHERE a.payment_id = p.id), '[]') AS attempts
         FROM payments p WHERE p.booking_id = $1 ORDER BY p.id DESC`, [booking.id]
    );
    res.set("Cache-Control", "no-store").json({ payments });
});

// Recover a captured test payment when checkout or webhook delivery was interrupted.
const reconcileOrder = bookingHandler(async (req,res) => {
    if (!positiveId(req.params.id)) throw bookingError(400,"Invalid booking ID.");
    const {rows:[known]} = await db.query(
        `SELECT p.id,p.razorpay_order_id FROM payments p JOIN bookings b ON b.id=p.booking_id
         WHERE p.booking_id=$1 AND b.seeker_id=$2 AND p.razorpay_order_id IS NOT NULL
         ORDER BY p.id DESC LIMIT 1`,[req.params.id,req.user.userId]);
    if (!known) throw bookingError(404,"No checkout order found.");
    const order = await razorpay.request("/orders/"+encodeURIComponent(known.razorpay_order_id)+"/payments");
    const captured = order.items?.find(item=>item.status==="captured");
    if (!captured) return res.status(202).json({message:"No captured payment reported yet."});
    const result = await transaction(async client=>{
        const booking=await lockBooking(client,req.params.id,req.user.userId);
        const {rows:[payment]}=await client.query("SELECT * FROM payments WHERE id=$1 FOR UPDATE",[known.id]);
        return applyPayment(client,booking,payment,captured,true);
    });
    if (result.refund) await submitReservedRefund(result.refund).catch(()=>console.warn("Refund queued",known.id));
    res.json({message:"Payment reconciled.",status:result.booking.status});
});

module.exports = { reconcileOrder, createPayment, verifyPayment, razorpayWebhook, paymentHistory, recordFailedAttempt };
