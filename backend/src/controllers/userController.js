const db = require("../config/db");
const { validName, validPhone } = require("../services/accountValidation");


const getMe = async (req, res) => {
    try {
        const userId = req.user.userId;

        const result = await db.query(
            `SELECT
                id,
                name,
                email,
                phone,
                role,
                verification_status,
                rating_avg,
                created_at,
                account_status,
                bio
             FROM users
             WHERE id = $1`,
            [userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        // Fetch confirmed violations (flags)
        const flagsResult = await db.query(
            `SELECT
                uv.id,
                uv.violation_type,
                uv.severity,
                uv.created_at
             FROM user_violations uv
             WHERE uv.user_id = $1
             ORDER BY uv.created_at DESC`,
            [userId]
        );

        res.status(200).json({
            user: {
                ...result.rows[0],
                flags: flagsResult.rows,
                totalFlags: flagsResult.rows.length
            }
        });

    } catch (error) {
        console.error("Get profile error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};

const updateMe = async (req, res) => {
    try {
        const userId = req.user.userId;
        const { name, bio } = req.body;
        if (Object.keys(req.body).some((key) => !["name", "bio"].includes(key))) {
            return res.status(400).json({ message: "Verify phone changes separately." });
        }
        if (name === undefined && bio === undefined ||
            name !== undefined && !validName(name) ||
            bio !== undefined && (typeof bio !== "string" || bio.trim().length > 500)) {
            return res.status(400).json({ message: "Enter a valid name or bio (up to 500 characters)." });
        }

        const result = await db.query(
            `UPDATE users
             SET
                name = COALESCE($1, name),
                bio = COALESCE($2, bio)
             WHERE id = $3
             RETURNING
                id,
                name,
                email,
                phone,
                role,
                verification_status,
                rating_avg,
                created_at,
                account_status,
                bio`,
            [name?.trim() ?? null, bio?.trim() ?? null, userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        res.status(200).json({
            message: "Profile updated successfully",
            user: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ message: "That phone number is already registered." });
        }
        console.error("Update profile error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};

const verifyUser = async (req, res) => {
    try {
        const userId = req.params.id;

        const result = await db.query(
            `UPDATE users
             SET verification_status = 'verified'
             WHERE id = $1
             RETURNING
                id,
                name,
                email,
                phone,
                role,
                verification_status`,
            [userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        res.status(200).json({
            message: "User verified successfully",
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Verify user error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};

const changeRole = async (req, res) => {
    try {
        const userId = req.user.userId;
        const { role } = req.body;

        if (req.user.role === "admin") {
            return res.status(403).json({ message: "Admin accounts cannot change their role here." });
        }
        if (!["seeker", "owner"].includes(role)) {
            return res.status(400).json({
                message: "Role must be either seeker or owner"
            });
        }

        const result = await db.query(
            `UPDATE users
             SET role = $1
             WHERE id = $2 AND role <> 'admin' AND account_status='ACTIVE'
               AND ($1 <> 'seeker' OR (NOT EXISTS (SELECT 1 FROM parking_spaces WHERE owner_id=$2 AND archived_at IS NULL)
               AND NOT EXISTS (SELECT 1 FROM wallet_settlements WHERE owner_id=$2 AND status <> 'settled')))
               AND NOT EXISTS (SELECT 1 FROM bookings b JOIN parking_spaces p ON p.id=b.parking_space_id WHERE (p.owner_id=$2 OR b.seeker_id=$2) AND b.status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE','CANCELLATION_PENDING'))
             RETURNING id, name, email, phone, role,
                       verification_status, rating_avg`,
            [role, userId]
        );

        if (result.rows.length === 0) {
            return res.status(409).json({ message: "Resolve open bookings, listings and earnings before switching roles."
            });
        }

        res.status(200).json({
            message: "Role updated successfully",
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Change role error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};

module.exports = {
    getMe,
    updateMe,
    verifyUser,
    changeRole
};
