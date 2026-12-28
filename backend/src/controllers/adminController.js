
const db = require("../config/db");
const { notifyBooking } = require("../services/notificationService");

// ==================== EXISTING PAYOUT FUNCTIONS ====================

const getAllPayouts = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT
                p.id,
                p.owner_id,
                u.name AS owner_name,
                p.amount,
                p.status,
                p.payout_reference,
                p.created_at,
                p.processed_at,
                COUNT(pi.id)::integer AS settlement_count
             FROM owner_payouts p
             JOIN users u ON u.id = p.owner_id
             LEFT JOIN owner_payout_items pi
                ON pi.payout_id = p.id
             GROUP BY p.id, u.name
             ORDER BY
                CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END,
                p.created_at DESC`
        );

        return res.status(200).json({
            message: "All payout requests fetched successfully",
            payouts: result.rows
        });
    } catch (error) {
        console.error("Get all payouts error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch payout requests"
        });
    }
};

const updatePayoutStatus = async (req, res) => {
    const client = await db.connect();
    let transactionStarted = false;

    try {
        const payoutId = Number(req.params.id);
        const { action } = req.body;

        if (!Number.isInteger(payoutId) || payoutId <= 0) {
            return res.status(400).json({
                message: "Invalid payout ID"
            });
        }

        if (!["process", "reject"].includes(action)) {
            return res.status(400).json({
                message: "Action must be process or reject"
            });
        }

        await client.query("BEGIN");
        transactionStarted = true;

        const payoutResult = await client.query(
            `SELECT id, owner_id, amount, status
             FROM owner_payouts
             WHERE id = $1
             FOR UPDATE`,
            [payoutId]
        );

        if (payoutResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(404).json({
                message: "Payout not found"
            });
        }

        const payout = payoutResult.rows[0];

        if (payout.status !== "pending") {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(409).json({
                message: "Only pending payouts can be processed or rejected"
            });
        }

        const itemsResult = await client.query(
            `SELECT settlement_id
             FROM owner_payout_items
             WHERE payout_id = $1
             ORDER BY settlement_id
             FOR UPDATE`,
            [payoutId]
        );

        if (itemsResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;
            return res.status(409).json({
                message: "Payout has no linked settlements"
            });
        }

        const settlementIds = itemsResult.rows.map(
            row => row.settlement_id
        );

        if (action === "process") {
            const settlementResult = await client.query(
                `UPDATE wallet_settlements
                 SET status = 'settled',
                     settled_at = CURRENT_TIMESTAMP
                 WHERE id = ANY($1::integer[])
                   AND owner_id = $2
                   AND status = 'withdrawal_requested'
                 RETURNING id`,
                [settlementIds, payout.owner_id]
            );

            if (settlementResult.rows.length !== settlementIds.length) {
                throw new Error(
                    "Payout settlements are not in the expected state"
                );
            }

            await client.query(
                `UPDATE owner_payouts
                 SET status = 'processed',
                     processed_at = CURRENT_TIMESTAMP,
                     payout_reference = 'SIMULATED-' || id
                 WHERE id = $1`,
                [payoutId]
            );
        } else {
            const settlementResult = await client.query(
                `UPDATE wallet_settlements
                 SET status = 'pending',
                     settled_at = NULL
                 WHERE id = ANY($1::integer[])
                   AND owner_id = $2
                   AND status = 'withdrawal_requested'
                 RETURNING id`,
                [settlementIds, payout.owner_id]
            );

            if (settlementResult.rows.length !== settlementIds.length) {
                throw new Error(
                    "Payout settlements are not in the expected state"
                );
            }

            await client.query(
                `UPDATE owner_payouts
                 SET status = 'rejected',
                     processed_at = CURRENT_TIMESTAMP,
                     payout_reference = 'REJECTED-' || id
                 WHERE id = $1`,
                [payoutId]
            );
        }

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(200).json({
            message: action === "process"
                ? "Payout marked as processed (simulated; no bank transfer occurred)"
                : "Payout rejected; earnings released back to pending",
            payoutId,
            status: action === "process" ? "processed" : "rejected"
        });
    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error("Payout rollback error:", rollbackError.name);
            }
        }

        console.error("Admin payout update error:", error.name);
        return res.status(500).json({
            message: "Unable to update payout status"
        });
    } finally {
        client.release();
    }
};

// ==================== PARKING APPROVAL QUEUE ====================

// Get all pending parking listings for admin review
const getPendingParkings = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT
                ps.id,
                ps.owner_id,
                ps.title,
                ps.description,
                ps.address,
                ps.latitude,
                ps.longitude,
                ps.price_per_hour,
                ps.is_available,
                ps.photos,
                ps.approval_status, ps.proposed_edit,
                ps.rejection_reason,
                ps.created_at,
                u.name AS owner_name,
                u.email AS owner_email,
                u.phone AS owner_phone
             FROM parking_spaces ps
             JOIN users u ON u.id = ps.owner_id
             WHERE (ps.approval_status='PENDING' OR ps.proposed_edit->>'approval_status'='PENDING') AND ps.archived_at IS NULL
             ORDER BY ps.created_at ASC`
        );

        return res.status(200).json({
            message: "Pending parking listings fetched successfully",
            parkings: result.rows.map(require("../services/listingRevision").preview)
        });
    } catch (error) {
        console.error("Get pending parkings error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch pending parking listings"
        });
    }
};

// Approve a pending parking listing
const getAdminOverview = async (req, res) => {
    try {
        const [
            usersResult,
            parkingsResult,
            bookingsResult,
            paymentsResult,
            revenueResult
        ] = await Promise.all([
            // Total users and role-wise counts
            db.query(`
                SELECT
                    COUNT(*)::integer AS total,
                    COUNT(*) FILTER (
                        WHERE role = 'seeker'
                    )::integer AS seekers,
                    COUNT(*) FILTER (
                        WHERE role = 'owner'
                    )::integer AS owners,
                    COUNT(*) FILTER (
                        WHERE role = 'both'
                    )::integer AS both_roles,
                    COUNT(*) FILTER (
                        WHERE role = 'admin'
                    )::integer AS admins
                FROM users
            `),

            // Parking listing counts
            db.query(`
                SELECT
                    COUNT(*)::integer AS total,
                    COUNT(*) FILTER (
                        WHERE approval_status = 'PENDING' OR p.proposed_edit->>'approval_status'='PENDING'
                    )::integer AS pending,
                    COUNT(*) FILTER (
                        WHERE approval_status = 'APPROVED'
                    )::integer AS approved,
                    COUNT(*) FILTER (WHERE p.approval_status = 'REJECTED')::integer AS rejected,
                    COUNT(*) FILTER (WHERE p.approval_status = 'APPROVED' AND p.is_available
                        AND p.admin_deactivated_at IS NULL AND u.account_status = 'ACTIVE')::integer AS active
                FROM parking_spaces p JOIN users u ON u.id = p.owner_id WHERE p.archived_at IS NULL
            `),

            // Booking counts
            db.query(`
                SELECT
                    COUNT(*)::integer AS total,
                    COUNT(*) FILTER (
                        WHERE status = 'PENDING_PAYMENT'
                    )::integer AS pending_payment,
                    COUNT(*) FILTER (
                        WHERE status = 'CONFIRMED'
                    )::integer AS confirmed,
                    COUNT(*) FILTER (
                        WHERE status = 'ACTIVE'
                    )::integer AS active,
                    COUNT(*) FILTER (
                        WHERE status = 'COMPLETED'
                    )::integer AS completed,
                    COUNT(*) FILTER (
                        WHERE status = 'CANCELLED'
                    )::integer AS cancelled,
                    COUNT(*) FILTER (
                        WHERE status = 'PAYMENT_FAILED'
                    )::integer AS payment_failed,
                    COUNT(*) FILTER (
                        WHERE status = 'EXPIRED'
                    )::integer AS expired
                FROM bookings
            `),

            // Payment totals
            db.query(`
                SELECT
                    COUNT(*) FILTER (
                        WHERE status = 'SUCCESS'
                    )::integer AS successful_count,
                    COALESCE(
                        SUM(amount) FILTER (
                            WHERE status = 'SUCCESS'
                        ), 0
                    ) AS successful_amount,
                    COUNT(*) FILTER (
                        WHERE status = 'PENDING'
                    )::integer AS pending_count,
                    COUNT(*) FILTER (
                        WHERE status = 'FAILED'
                    )::integer AS failed_count,
                    COUNT(*) FILTER (
                        WHERE status = 'REFUNDED'
                    )::integer AS refunded_count,
                    COALESCE(
                        SUM(amount) FILTER (
                            WHERE status = 'REFUNDED'
                        ), 0
                    ) AS refunded_amount
                FROM payments
            `),
            db.query("SELECT COALESCE(SUM(platform_fee),0) AS revenue FROM wallet_settlements")
        ]);

        return res.status(200).json({
            message: "Admin overview fetched successfully",
            overview: {
                users: usersResult.rows[0],
                parkings: parkingsResult.rows[0],
                bookings: bookingsResult.rows[0],
                payments: paymentsResult.rows[0],
                revenue: revenueResult.rows[0].revenue
            }
        });

    } catch (error) {
        console.error("Admin overview error:", error.name);

        return res.status(500).json({
            message: "Unable to fetch admin overview"
        });
    }
};


const getAllUsers = async (req, res) => {
    try {
        const result = await db.query(`
            SELECT
                id,
                name,
                email,
                phone,
                role,
                verification_status,
                account_status,
                created_at
            FROM users
            ORDER BY created_at DESC
        `);

        return res.status(200).json({
            message: "Users fetched successfully",
            users: result.rows
        });
    } catch (error) {
        console.error("Admin get users error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch users"
        });
    }
};


const getAllParkings = async (req, res) => {
    try {
        const result = await db.query(`
            SELECT
                ps.id,
                ps.title,
                ps.address,
                ps.price_per_hour,
                ps.is_available,
                ps.approval_status, ps.proposed_edit,
                ps.rejection_reason,
                ps.created_at,
                ps.owner_id, ps.description, ps.photos, ps.capacity, ps.vehicle_types, ps.latitude, ps.longitude,
                ps.admin_deactivated_at, ps.archived_at, u.account_status AS owner_account_status,
                u.name AS owner_name,
                u.email AS owner_email
            FROM parking_spaces ps
            JOIN users u ON u.id = ps.owner_id
            ORDER BY ps.created_at DESC
        `);

        return res.status(200).json({
            message: "Parkings fetched successfully",
            parkings: result.rows.map(require("../services/listingRevision").preview)
        });
    } catch (error) {
        console.error("Admin get parkings error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch parkings"
        });
    }
};


const getAllBookings = async (req, res) => {
    try {
        const result = await db.query(`
            SELECT
                b.id,
                b.seeker_id,
                seeker.name AS seeker_name,
                seeker.email AS seeker_email,
                b.parking_space_id,
                ps.title AS parking_title,
                ps.address AS parking_address,
                ps.owner_id,
                owner.name AS owner_name,
                b.date::text AS date,
                b.start_time,
                b.end_time,
                b.amount,
                b.status,
                b.created_at
            FROM bookings b
            JOIN users seeker ON seeker.id = b.seeker_id
            JOIN parking_spaces ps ON ps.id = b.parking_space_id
            JOIN users owner ON owner.id = ps.owner_id
            ORDER BY b.created_at DESC
        `);

        return res.status(200).json({
            message: "Bookings fetched successfully",
            bookings: result.rows
        });
    } catch (error) {
        console.error("Admin get bookings error:", error.name);
        return res.status(500).json({
            message: "Unable to fetch bookings"
        });
    }
};



const getAllReports = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT
                r.id,
                r.reporter_id,
                reporter.name AS reporter_name,
                r.reported_user_id,
                reported.name AS reported_user_name,
                r.booking_id,
                r.category,
                r.description,
                r.evidence_urls,
                r.status,
                r.admin_notes,
                r.created_at,
                r.reviewed_at
             FROM user_reports r
             JOIN users reporter ON reporter.id = r.reporter_id
             JOIN users reported ON reported.id = r.reported_user_id
             ORDER BY
                CASE WHEN r.status = 'PENDING' THEN 0
                     WHEN r.status = 'UNDER_REVIEW' THEN 1
                     ELSE 2
                END,
                r.created_at DESC`
        );

        return res.status(200).json({
            message: "Reports fetched successfully",
            reports: result.rows
        });

    } catch (error) {
        console.error("Get all reports error:", error.name);

        return res.status(500).json({
            message: "Unable to fetch reports"
        });
    }
};


const getReportById = async (req, res) => {
    try {
        const reportId = Number(req.params.id);

        if (!Number.isInteger(reportId) || reportId <= 0) {
            return res.status(400).json({
                message: "Invalid report ID"
            });
        }

        const result = await db.query(
            `SELECT
                r.*,
                reporter.name AS reporter_name,
                reporter.email AS reporter_email,
                reported.name AS reported_user_name,
                reported.email AS reported_user_email,
                b.status AS booking_status,
                b.amount AS booking_amount,
                b.date AS booking_date,
                b.start_time,
                b.end_time,
                ps.title AS parking_title,
                ps.address AS parking_address,
                ps.owner_id,
                b.seeker_id
             FROM user_reports r
             JOIN users reporter ON reporter.id = r.reporter_id
             JOIN users reported ON reported.id = r.reported_user_id
             JOIN bookings b ON b.id = r.booking_id
             JOIN parking_spaces ps ON ps.id = b.parking_space_id
             WHERE r.id = $1`,
            [reportId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "Report not found"
            });
        }

        return res.status(200).json({
            message: "Report details fetched successfully",
            report: result.rows[0]
        });

    } catch (error) {
        console.error("Get report details error:", error.name);

        return res.status(500).json({
            message: "Unable to fetch report details"
        });
    }
};


const reviewReport = async (req, res) => {
    const client = await db.connect();
    let transactionStarted = false;

    try {
        const reportId = Number(req.params.id);
        const adminId = Number(req.user.userId);

        const { action, adminNotes, severity } = req.body;

        if (!Number.isInteger(reportId) || reportId <= 0) {
            return res.status(400).json({
                message: "Invalid report ID"
            });
        }

        if (!Number.isInteger(adminId) || adminId <= 0) {
            return res.status(401).json({
                message: "Invalid admin identity"
            });
        }

        if (!["confirm", "dismiss"].includes(action)) {
            return res.status(400).json({
                message: "Action must be confirm or dismiss"
            });
        }

        if (
            adminNotes !== undefined &&
            (typeof adminNotes !== "string" || adminNotes.length > 2000)
        ) {
            return res.status(400).json({
                message: "Admin notes must be a string of maximum 2000 characters"
            });
        }

        if (
            severity !== undefined &&
            !["LOW", "MEDIUM", "HIGH"].includes(severity)
        ) {
            return res.status(400).json({
                message: "Invalid violation severity"
            });
        }

        await client.query("BEGIN");
        transactionStarted = true;

        // Lock report to prevent duplicate review
        const reportResult = await client.query(
            `SELECT *
             FROM user_reports
             WHERE id = $1
             FOR UPDATE`,
            [reportId]
        );

        if (reportResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(404).json({
                message: "Report not found"
            });
        }

        const report = reportResult.rows[0];

        if (!["PENDING", "UNDER_REVIEW"].includes(report.status)) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(409).json({
                message: "This report has already been reviewed",
                currentStatus: report.status
            });
        }

        const notes = adminNotes?.trim() || null;

        if (action === "dismiss") {
            await client.query(
                `UPDATE user_reports
                 SET status = 'DISMISSED',
                     admin_notes = $2,
                     reviewed_by = $3,
                     reviewed_at = CURRENT_TIMESTAMP
                 WHERE id = $1`,
                [reportId, notes, adminId]
            );

            await client.query(
                `INSERT INTO admin_action_logs
                 (admin_id, target_user_id, action, description, metadata)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                    adminId,
                    report.reported_user_id,
                    "REPORT_DISMISSED",
                    "Admin dismissed a user report",
                    JSON.stringify({ reportId, adminNotes: notes })
                ]
            );

            await client.query("COMMIT");
            transactionStarted = false;

            return res.status(200).json({
                message: "Report dismissed successfully",
                status: "DISMISSED",
                strikes: null
            });
        }

        // Lock target user to serialize violation count
        // and suspension request creation.
        const targetUserResult = await client.query(
    `SELECT id
     FROM users
     WHERE id = $1
     FOR UPDATE`,
    [report.reported_user_id]
);

if (targetUserResult.rows.length === 0) {
    throw new Error("Reported user no longer exists");
}

        if (targetUserResult.rows.length === 0) {
            throw new Error("Reported user no longer exists");
        }

        // Create one confirmed violation for this report
        await client.query(
            `INSERT INTO user_violations
             (user_id, report_id, violation_type, severity, confirmed_by)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                report.reported_user_id,
                reportId,
                report.category,
                severity || "MEDIUM",
                adminId
            ]
        );

        await client.query(
            `UPDATE user_reports
             SET status = 'CONFIRMED',
                 admin_notes = $2,
                 reviewed_by = $3,
                 reviewed_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [reportId, notes, adminId]
        );

        const countResult = await client.query(
            `SELECT COUNT(*)::integer AS total
             FROM user_violations
             WHERE user_id = $1`,
            [report.reported_user_id]
        );

        const totalStrikes = countResult.rows[0].total;

        let suspensionPending = false;

        if (totalStrikes >= 3) {
            const existingSuspension = await client.query(
                `SELECT id,status
                 FROM user_suspensions
                 WHERE user_id = $1
                   AND status IN ('PENDING', 'ACTIVE')
                 LIMIT 1`,
                [report.reported_user_id]
            );

            if (existingSuspension.rows.length === 0) {
                await client.query(
                    `INSERT INTO user_suspensions
                     (user_id, reason, status)
                     VALUES ($1, $2, 'PENDING')`,
                    [
                        report.reported_user_id,
                        "Three or more confirmed violations"
                    ]
                );

                suspensionPending = true;
            } else {
                suspensionPending =
                    existingSuspension.rows[0].status !== "ACTIVE";
            }
        }

        await client.query(
            `INSERT INTO admin_action_logs
             (admin_id, target_user_id, action, description, metadata)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                adminId,
                report.reported_user_id,
                "REPORT_CONFIRMED",
                "Admin confirmed a user violation",
                JSON.stringify({
                    reportId,
                    severity: severity || "MEDIUM",
                    totalStrikes,
                    suspensionPending
                })
            ]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(200).json({
            message: "Report confirmed successfully",
            status: "CONFIRMED",
            totalStrikes,
            suspensionPending,
            suspensionRequired: totalStrikes >= 3
        });

    } catch (error) {
    if (transactionStarted) {
        await client.query("ROLLBACK");
    }

    console.error("REVIEW REPORT ERROR:", error.name);

    return res.status(500).json({
        message: "Unable to review report"
    });
} finally {
    client.release();
}
};

// Get all pending suspension requests
const getPendingSuspensions = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT
                s.id AS suspension_id,
                s.user_id,
                s.reason,
                s.status,
                s.created_at,
                u.name,
                u.email,
                u.role,
                u.account_status,
                (
                    SELECT COUNT(*)::integer
                    FROM user_violations v
                    WHERE v.user_id = s.user_id
                ) AS total_strikes
             FROM user_suspensions s
             JOIN users u ON u.id = s.user_id
             WHERE s.status = 'PENDING'
             ORDER BY s.created_at ASC`
        );

        return res.status(200).json({
            count: result.rows.length,
            suspensions: result.rows
        });

    } catch (error) {
        console.error("GET PENDING SUSPENSIONS ERROR:", error.name);
        return res.status(500).json({
            message: "Unable to fetch pending suspensions"
        });
    }
};


// Approve or reject a suspension request
const reviewSuspension = async (req, res) => {
    const client = await db.connect();
    let transactionStarted = false;

    try {
        const suspensionId = Number(req.params.id);
        const adminId = Number(req.user.userId);
        const { action } = req.body;

        if (!Number.isInteger(suspensionId) || suspensionId <= 0) {
            return res.status(400).json({
                message: "Invalid suspension ID"
            });
        }

        if (!Number.isInteger(adminId) || adminId <= 0) {
            return res.status(401).json({
                message: "Invalid admin identity"
            });
        }

        if (!["approve", "reject"].includes(action)) {
            return res.status(400).json({
                message: "Action must be approve or reject"
            });
        }

        await client.query("BEGIN");
        transactionStarted = true;

        // Lock suspension request
        const suspensionResult = await client.query(
            `SELECT *
             FROM user_suspensions
             WHERE id = $1
             FOR UPDATE`,
            [suspensionId]
        );

        if (suspensionResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(404).json({
                message: "Suspension request not found"
            });
        }

        const suspension = suspensionResult.rows[0];

        if (suspension.status !== "PENDING") {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(409).json({
                message: "This suspension request has already been reviewed",
                currentStatus: suspension.status
            });
        }

        // Lock target user
        const userResult = await client.query(
            `SELECT id, account_status
             FROM users
             WHERE id = $1
             FOR UPDATE`,
            [suspension.user_id]
        );

        if (userResult.rows.length === 0) {
            throw new Error("Target user no longer exists");
        }

        let newStatus;
        let cancelledBookings = 0;
        let refundRequestsCreated = 0;

        if (action === "approve") {
            await client.query(
                `UPDATE user_suspensions
                 SET status = 'ACTIVE',
                     approved_by = $2,
                     start_date = CURRENT_TIMESTAMP
                 WHERE id = $1`,
                [suspensionId, adminId]
            );

            await client.query(
                `UPDATE users
                 SET account_status = 'SUSPENDED', refresh_token = NULL
                 WHERE id = $1`,
                [suspension.user_id]
            );
            const { rows: affectedBookings } = await client.query(
                `SELECT b.id,b.status,b.seeker_id,ps.owner_id
                 FROM bookings b JOIN parking_spaces ps ON ps.id = b.parking_space_id
                 WHERE (b.seeker_id = $1 OR ps.owner_id = $1) AND b.status IN ('PENDING_PAYMENT','CONFIRMED')
                 ORDER BY b.id FOR UPDATE OF b`, [suspension.user_id]
            );

            for (const booking of affectedBookings) {
                if (booking.status === "CONFIRMED") {
                    const { rows: [payment] } = await client.query(
                        `SELECT id,amount FROM payments WHERE booking_id = $1 AND status = 'SUCCESS'
                         ORDER BY id DESC LIMIT 1 FOR UPDATE`, [booking.id]
                    );
                    if (!payment) throw new Error(`Successful payment not found for booking ${booking.id}`);
                    await client.query(
                        `INSERT INTO refund_requests (booking_id,payment_id,requested_by,reason,amount,status)
                         VALUES ($1,$2,$3,'Refund requested due to account suspension',$4,'PENDING_APPROVAL')`,
                        [booking.id,payment.id,adminId,payment.amount]
                    );
                    refundRequestsCreated++;
                } else {
                    await client.query("UPDATE payments SET status = 'FAILED' WHERE booking_id = $1 AND status = 'PENDING'", [booking.id]);
                }
                await client.query("UPDATE bookings SET status = 'CANCELLED' WHERE id = $1", [booking.id]);
                await notifyBooking(client, booking.id, "cancelled", [booking.seeker_id,booking.owner_id].map(userId =>
                    [userId,"BOOKING_CANCELLED","Booking cancelled",`ParkShare cancelled booking #${booking.id}.`]));
                cancelledBookings++;
            }
            newStatus = "ACTIVE";

        } else {
            await client.query(
                `UPDATE user_suspensions
                 SET status = 'REJECTED'
                 WHERE id = $1`,
                [suspensionId]
            );

            // Rejection does not change the user's account status.
            newStatus = "REJECTED";
        }

        // Record admin action
        await client.query(
            `INSERT INTO admin_action_logs
             (admin_id, target_user_id, action, description, metadata)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                adminId,
                suspension.user_id,
                action === "approve"
                    ? "SUSPENSION_APPROVED"
                    : "SUSPENSION_REJECTED",
                action === "approve"
                    ? "Admin approved user suspension"
                    : "Admin rejected user suspension",
                JSON.stringify({
                    suspensionId,
                    previousStatus: "PENDING",
                    newStatus
                })
            ]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(200).json({
            cancelledBookings,
            refundRequestsCreated,
            message: action === "approve"
                ? "User suspension approved successfully"
                : "User suspension rejected successfully",
            suspensionId,
            status: newStatus,
            accountStatus: action === "approve"
                ? "SUSPENDED"
                : userResult.rows[0].account_status
        });

    } catch (error) {
        if (transactionStarted) {
            await client.query("ROLLBACK");
        }

        console.error("REVIEW SUSPENSION ERROR:", error.name);

        return res.status(500).json({
            message: "Unable to review suspension"
        });

    } finally {
        client.release();
    }
};
module.exports = {
    getAllPayouts,
    updatePayoutStatus,
    getPendingParkings,
    getAllUsers,
    getAllParkings,
    getAllBookings,
    getAdminOverview,
    getAllReports,
    getReportById,
    reviewReport,
    getPendingSuspensions,
    reviewSuspension
};
