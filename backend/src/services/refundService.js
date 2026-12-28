const db = require("../config/db");
const razorpay = require("../config/razorpay");
const { transaction, bookingError } = require("./bookingTransaction");

async function reserveRefund(client, payment) {
    if (!payment || payment.status !== "SUCCESS" || !payment.razorpay_payment_id) {
        throw bookingError(409, "A captured Razorpay payment is required to issue a refund.");
    }
    if (["PENDING", "PROCESSED"].includes(payment.refund_status)) return payment;
    const { rows: [reserved] } = await client.query(
        `UPDATE payments SET refund_status = 'PENDING', refund_amount = amount,
            refund_requested_at = NOW(), refund_checks=0, refund_next_check=now()+interval '1 minute',
            refund_generation=refund_generation + CASE WHEN refund_status='FAILED' THEN 1 ELSE 0 END, razorpay_refund_id = NULL
         WHERE id = $1 RETURNING *`, [payment.id]
    );
    return reserved;
}

async function applyRefund(client, payment, refund) {
    if (payment.refund_generation>0 && !payment.razorpay_refund_id && String(refund.notes?.generation)!==String(payment.refund_generation)) return;
    if (payment.razorpay_refund_id && payment.razorpay_refund_id !== refund.id) return;
    if (payment.refund_status === "PROCESSED" || Number(refund.amount) !== Math.round(Number(payment.amount) * 100)) return;
    const status = { processed: "PROCESSED", failed: "FAILED", pending: "PENDING" }[refund.status];
    if (payment.refund_status === "FAILED" && status === "PENDING") return;
    if (!status || !refund.id || refund.payment_id !== payment.razorpay_payment_id) return;
    await client.query(
        `UPDATE payments SET razorpay_refund_id = $2, refund_status = $3::varchar,
            status = CASE WHEN $3::varchar = 'PROCESSED' THEN 'REFUNDED' ELSE status END,
            refund_amount = amount, refunded_at = CASE WHEN $3::varchar = 'PROCESSED' THEN COALESCE(refunded_at, NOW()) ELSE refunded_at END
         WHERE id = $1`, [payment.id, refund.id, status]
    );
    await client.query(
        `UPDATE refund_requests
         SET status = $2::varchar, razorpay_refund_id = $3,
             processed_at = CASE WHEN $2::varchar = 'PROCESSED' THEN now() ELSE NULL END
         WHERE payment_id = $1`,
        [payment.id,status==="PENDING"?"SUBMITTED":status,refund.id]);
    if (status !== "PENDING") {
        await client.query(
            "UPDATE bookings SET status = $2 WHERE id = $1 AND status = 'CANCELLATION_PENDING'",
            [payment.booking_id, "CANCELLED"]
        );
        if (status !== payment.refund_status) {
            const refunded = status === "PROCESSED";
            await client.query(
                `INSERT INTO notifications (user_id, type, title, message)
                 SELECT seeker_id, $2, $3, $4 FROM bookings WHERE id = $1`,
                [payment.booking_id, refunded ? "REFUND_PROCESSED" : "REFUND_FAILED",
                    refunded ? "Refund processed" : "Refund failed",
                    refunded ? `Razorpay processed your refund for booking #${payment.booking_id}.`
                        : `Razorpay reported a refund failure for booking #${payment.booking_id}.`]
            );
        }
    }
}

async function submitReservedRefund(payment) {
    if (!payment || payment.refund_status !== "PENDING") return;
    const path = `/payments/${encodeURIComponent(payment.razorpay_payment_id)}/refund`;
    const refund = payment.razorpay_refund_id
        ? await razorpay.request(`/refunds/${encodeURIComponent(payment.razorpay_refund_id)}`)
        : await razorpay.request(path, {
            method: "POST", headers: { "X-Refund-Idempotency": `parkshare-refund-${payment.razorpay_payment_id}` + (payment.refund_generation ? "-" + payment.refund_generation : "") },
            body: { amount: Math.round(Number(payment.amount) * 100), notes: { generation:String(payment.refund_generation), booking_id: String(payment.booking_id) } }
        });
    await transaction(async client => {
        await client.query("SELECT id FROM bookings WHERE id = $1 FOR UPDATE", [payment.booking_id]);
        const { rows: [current] } = await client.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [payment.id]);
        if (current?.refund_generation === payment.refund_generation) await applyRefund(client, current, {...refund,notes:{generation:payment.refund_generation}});
    });
}

let running = false;
async function reconcileRefunds() {
    if (running || !process.env.RAZORPAY_KEY_ID?.startsWith("rzp_test_")) return;
    running = true;
    try {
        const { rows } = await db.query(
            `WITH due AS (
                SELECT id FROM payments WHERE refund_status='PENDING' AND status='SUCCESS'
                AND razorpay_payment_id IS NOT NULL AND (refund_next_check IS NULL OR refund_next_check<=now())
                ORDER BY refund_next_check NULLS FIRST,id LIMIT 15 FOR UPDATE SKIP LOCKED
             ) UPDATE payments p SET refund_checks=refund_checks+1,
                refund_next_check=now()+ interval '1 minute' * power(2,least(refund_checks,6))
             FROM due WHERE p.id=due.id RETURNING p.*`
        );
        for (const payment of rows) {
            await submitReservedRefund(payment).catch(() => console.warn("Refund pending", payment.id));
        }
    } catch (error) {
        console.error("Unable to reconcile pending refunds:", error.name);
    } finally { running = false; }
}

module.exports = { reserveRefund, applyRefund, submitReservedRefund, reconcileRefunds };
