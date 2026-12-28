
const db = require("../config/db");

// 1. Owner earnings summary
const getOwnerEarnings = async (req, res) => {
    try {
        const ownerId = req.user.userId;

        const result = await db.query(
            `SELECT
                COUNT(*) AS settlement_count,
                COALESCE(SUM(gross_amount), 0) AS gross_amount,
                COALESCE(SUM(platform_fee), 0) AS platform_fee,

                COALESCE(SUM(owner_earning) FILTER (
                    WHERE status = 'pending'
                ), 0) AS pending_earnings,

                COALESCE(SUM(owner_earning) FILTER (
                    WHERE status = 'settled'
                ), 0) AS settled_earnings,

                COUNT(*) FILTER (
                    WHERE status = 'settled'
                ) AS settled_count,

                COALESCE(SUM(owner_earning) FILTER (
                    WHERE status = 'withdrawal_requested'
                ), 0) AS withdrawal_requested_earnings

             FROM wallet_settlements
             WHERE owner_id = $1`,
            [ownerId]
        );

        const row = result.rows[0];
        const {rows:ledger} = await db.query(
            `SELECT b.id AS booking_id, p.amount, p.refund_status,
                    CASE WHEN p.status='REFUNDED' THEN p.refund_amount ELSE 0 END AS refunded,
                    w.platform_fee,w.owner_earning,w.status AS settlement,transfer.payout_reference
             FROM parking_spaces ps JOIN bookings b ON b.parking_space_id=ps.id
             JOIN payments p ON p.booking_id=b.id AND p.status IN ('SUCCESS','REFUNDED')
             LEFT JOIN wallet_settlements w ON w.booking_id=b.id
             LEFT JOIN LATERAL (
                 SELECT o.payout_reference FROM owner_payout_items i JOIN owner_payouts o ON o.id=i.payout_id
                 WHERE i.settlement_id=w.id AND o.owner_id=$1 ORDER BY o.id DESC LIMIT 1
             ) transfer ON true
             WHERE ps.owner_id=$1 ORDER BY p.id DESC LIMIT 100`,[ownerId]);

        return res.json({
            message: "Owner earnings fetched successfully",
            earnings: {
                ledger,
                settlementCount: Number(row.settlement_count),
                grossAmount: Number(row.gross_amount),
                platformFee: Number(row.platform_fee),
                pendingEarnings: Number(row.pending_earnings),
                settledEarnings: Number(row.settled_earnings),
                settledCount: Number(row.settled_count),
                withdrawalRequestedEarnings:
                    Number(row.withdrawal_requested_earnings)
            }
        });
    } catch (error) {
        console.error("Owner earnings error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch owner earnings"
        });
    }
};

// 2. Request withdrawal of all available pending earnings
const requestWithdrawal = async (req, res) => {
    const client = await db.connect();
    let transactionStarted = false;

    try {
        const ownerId = req.user.userId;

        await client.query("BEGIN");
        transactionStarted = true;

        // Lock available settlements to prevent duplicate claims
        const settlementsResult = await client.query(
            `SELECT id, owner_earning
             FROM wallet_settlements
             WHERE owner_id = $1
               AND status = 'pending'
             ORDER BY id
             FOR UPDATE`,
            [ownerId]
        );

        const settlements = settlementsResult.rows;

        if (settlements.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(400).json({
                message: "No pending earnings available for withdrawal"
            });
        }

        const settlementIds = settlements.map(row => row.id);

        // Calculate total using PostgreSQL numeric arithmetic
        const totalResult = await client.query(
            `SELECT COALESCE(SUM(owner_earning), 0) AS total
             FROM wallet_settlements
             WHERE id = ANY($1::integer[])
               AND owner_id = $2
               AND status = 'pending'`,
            [settlementIds, ownerId]
        );

        const totalAmount = totalResult.rows[0].total;

        // Create withdrawal request
        const payoutResult = await client.query(
            `INSERT INTO owner_payouts (owner_id, amount, status)
             VALUES ($1, $2, 'pending')
             RETURNING id, owner_id, amount, status, created_at`,
            [ownerId, totalAmount]
        );

        const payout = payoutResult.rows[0];

        // Link every reserved settlement to this payout
        for (const settlement of settlements) {
            await client.query(
                `INSERT INTO owner_payout_items
                    (payout_id, settlement_id, amount)
                 VALUES ($1, $2, $3)`,
                [payout.id, settlement.id, settlement.owner_earning]
            );
        }

        // Reserve earnings so they cannot be requested twice
        await client.query(
            `UPDATE wallet_settlements
             SET status = 'withdrawal_requested'
             WHERE id = ANY($1::integer[])
               AND owner_id = $2
               AND status = 'pending'`,
            [settlementIds, ownerId]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(201).json({
            message: "Withdrawal request created successfully",
            note: "This is a simulated payout request; no bank transfer occurred.",
            payout
        });
    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error("Withdrawal rollback error:", rollbackError.name);
            }
        }

        console.error("Withdrawal request error:", error.name);

        return res.status(500).json({
            message: "Unable to create withdrawal request"
        });
    } finally {
        client.release();
    }
};

// 3. Owner payout history
const getPayoutHistory = async (req, res) => {
    try {
        const ownerId = req.user.userId;

        const result = await db.query(
            `SELECT
                p.id,
                p.amount,
                p.status,
                p.payout_reference,
                p.created_at,
                p.processed_at,
                COUNT(pi.id)::integer AS settlement_count
             FROM owner_payouts p
             LEFT JOIN owner_payout_items pi
                ON pi.payout_id = p.id
             WHERE p.owner_id = $1
             GROUP BY p.id
             ORDER BY p.created_at DESC`,
            [ownerId]
        );

        return res.json({
            message: "Payout history fetched successfully",
            payouts: result.rows
        });
    } catch (error) {
        console.error("Payout history error:", error.name);

        return res.status(500).json({
            message: "Unable to fetch payout history"
        });
    }
};

module.exports = {
    getOwnerEarnings,
    requestWithdrawal,
    getPayoutHistory
};
