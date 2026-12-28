const bcrypt = require("bcrypt");
const db = require("../config/db");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { signAccess, signRefresh } = require("../services/authSession");
const { emailAddress, validEmail, validName, validPhone, validPassword } = require("../services/accountValidation");

const login = async (req, res) => {
    try {
        const { password } = req.body;
        const email = emailAddress(req.body.email);

        if (!validEmail(email) || typeof password !== "string" || !password) {
            return res.status(400).json({
                message: "Email and password are required"
            });
        }


        const result = await db.query(
            "SELECT * FROM users WHERE lower(email) = $1",
            [email]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        const user = result.rows[0];


        const passwordMatch = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatch) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        if (user.account_status !== "ACTIVE") return res.status(403).json({ message: "This account is unavailable." });
        if (user.verification_status !== "verified") {
            return res.status(403).json({ message: "Verify your mobile number before signing in." });
        }

        const refreshToken = signRefresh(user);
        const accessToken = signAccess(user, refreshToken);
        const session = await db.query(
            "UPDATE users SET refresh_token = $1 WHERE id = $2 AND password_hash = $3 AND account_status = 'ACTIVE'",
            [refreshToken, user.id, user.password_hash]
        );
        if (!session.rowCount) {
            return res.status(401).json({ message: "Credentials changed. Please try again." });
        }

        res.status(200).json({
            message: "Login successful",
            accessToken,
            refreshToken,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role
            }
        });

    } catch (error) {
        console.error("Login error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};


const refreshAccessToken = async (req, res) => {
    try {
        const { refreshToken } = req.body;

        if (typeof refreshToken !== "string" || !refreshToken) {
            return res.status(400).json({
                message: "Refresh token is required"
            });
        }

        const decoded = jwt.verify(
            refreshToken,
            process.env.JWT_SECRET,
            { algorithms: ["HS256"] }
        );

        if (decoded.type !== "refresh" || !Number.isInteger(decoded.userId)) {
            return res.status(401).json({ message: "Invalid refresh token" });
        }

        const result = await db.query(
            `SELECT id, role
             FROM users
             WHERE id = $1
               AND refresh_token = $2 AND verification_status = 'verified' AND account_status = 'ACTIVE'`,
            [decoded.userId, refreshToken]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                message: "Invalid refresh token"
            });
        }

        const user = result.rows[0];

        const newAccessToken = signAccess(user, refreshToken);

        res.status(200).json({
            message: "Access token refreshed successfully",
            accessToken: newAccessToken
        });

    } catch (error) {
        console.error("Refresh token error:", error.name);

        return res.status(401).json({
            message: "Invalid or expired refresh token"
        });
    }
};




const register = async (req, res, next) => {
    const { name, phone, password, role = "seeker" } = req.body;
    const email = emailAddress(req.body.email);
    if (!validName(name) || !validEmail(email) || !validPhone(phone)) {
        return res.status(400).json({ message: "Enter a valid name, email and phone number (7–15 digits)." });
    }
    if (!validPassword(password)) {
        return res.status(400).json({ message: "Use at least 8 characters and at most 72 bytes for the password." });
    }
    if (!["seeker", "owner"].includes(role)) {
        return res.status(400).json({ message: "Choose Parking Seeker or Parking Owner." });
    }

    const client = await db.connect();
    try {
        const passwordHash = await bcrypt.hash(password, 10);
        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(otp, 10);
        await client.query("BEGIN");

        const result = await client.query(
            `INSERT INTO users (name, email, phone, password_hash, role)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING RETURNING id`,
            [name.trim(), email, phone.trim(), passwordHash, role]
        );
        let userId = result.rows[0]?.id;
        if (!userId) {
            const { rows: [pending] } = await client.query(
                `SELECT id, password_hash, role FROM users
                 WHERE lower(email) = $1 AND phone = $2 AND verification_status = 'unverified'
                 FOR UPDATE`,
                [email, phone.trim()]
            );
            if (!pending || pending.role !== role || !await bcrypt.compare(password, pending.password_hash)) {
                await client.query("ROLLBACK");
                return res.status(409).json({ message: "Email or phone is already registered." });
            }
            userId = pending.id;
        }

        const code = await client.query(
            `INSERT INTO account_otp_verifications (user_id, otp_hash, expires_at)
             VALUES ($1, $2, NOW() + INTERVAL '5 minutes')
             ON CONFLICT (user_id) DO UPDATE SET
                otp_hash = EXCLUDED.otp_hash, expires_at = EXCLUDED.expires_at,
                attempts = 0, last_sent_at = NOW(), verified_at = NULL
             WHERE account_otp_verifications.expires_at <= NOW()`,
            [userId, otpHash]
        );
        await client.query("COMMIT");
        const response = { message: "Enter the verification code to finish registration.", userId };
        if (code.rowCount && process.env.NODE_ENV !== "production") response.devOtp = otp;
        return res.status(result.rowCount ? 201 : 200).json(response);
    } catch (error) {
        await client.query("ROLLBACK");
        return next(error);
    } finally {
        client.release();
    }
};

const verifyAccount = async (req, res) => {
    const client = await db.connect();

    try {
        const { userId, otp } = req.body;

        if (!Number.isInteger(userId) || userId <= 0 || !otp) {
            return res.status(400).json({
                message: "User ID and OTP are required"
            });
        }

        if (!/^\d{6}$/.test(String(otp))) {
            return res.status(400).json({
                message: "OTP must be 6 digits"
            });
        }

        await client.query("BEGIN");

        await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
        // Lock OTP record
        const result = await client.query(
            `SELECT id, otp_hash, expires_at, attempts
             FROM account_otp_verifications
             WHERE user_id = $1
               AND verified_at IS NULL
             FOR UPDATE`,
            [userId]
        );

        if (result.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                message: "OTP not found. Please register again."
            });
        }

        const record = result.rows[0];

        if (new Date(record.expires_at) <= new Date()) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                message: "OTP expired. Please request a new OTP."
            });
        }

        if (record.attempts >= 5) {
            await client.query("ROLLBACK");

            return res.status(429).json({
                message: "Too many incorrect attempts"
            });
        }

        const matches = await bcrypt.compare(
            String(otp),
            record.otp_hash
        );

        if (!matches) {
            await client.query(
                `UPDATE account_otp_verifications
                 SET attempts = attempts + 1
                 WHERE id = $1`,
                [record.id]
            );

            await client.query("COMMIT");

            return res.status(400).json({
                message: "Invalid OTP"
            });
        }

        // Verify user account
        const userResult = await client.query(
            `UPDATE users
             SET verification_status = 'verified'
             WHERE id = $1
               AND verification_status = 'unverified' AND account_status = 'ACTIVE'
             RETURNING id, name, email, phone, role`,
            [userId]
        );

        if (userResult.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                message: "Account already verified or not found"
            });
        }

        // Mark OTP as used
        await client.query(
            `UPDATE account_otp_verifications
             SET verified_at = NOW()
             WHERE id = $1`,
            [record.id]
        );

        const user = userResult.rows[0];

        const refreshToken = signRefresh(user);
        const accessToken = signAccess(user, refreshToken);

        await client.query(
            `UPDATE users
             SET refresh_token = $1
             WHERE id = $2`,
            [refreshToken, user.id]
        );

        await client.query("COMMIT");

        return res.status(200).json({
            message: "Mobile number verified successfully",
            accessToken,
            refreshToken,
            user
        });

    } catch (error) {
        await client.query("ROLLBACK");

        console.error("OTP verification error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });

    } finally {
        client.release();
    }
};




const logout = async (req, res) => {
    try {
        const { refreshToken } = req.body;

        if (typeof refreshToken !== "string" || !refreshToken) {
            return res.status(400).json({
                message: "Refresh token is required"
            });
        }

        await db.query(
            `UPDATE users
             SET refresh_token = NULL
             WHERE refresh_token = $1
             RETURNING id`,
            [refreshToken]
        );


        res.status(200).json({
            message: "Logout successful"
        });

    } catch (error) {
        console.error("Logout error:", error.name);

        res.status(500).json({
            message: "Internal server error"
        });
    }
};




const resendOTP = async (req, res) => {
    const client = await db.connect();

    try {
        const { userId } = req.body;

        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({
                message: "User ID is required"
            });
        }

        await client.query("BEGIN");

        // Lock user row to prevent concurrent resend requests
        const userResult = await client.query(
            `SELECT id, verification_status, password_hash
             FROM users
             WHERE id = $1
             FOR UPDATE`,
            [userId]
        );

        if (userResult.rows.length === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                message: "User not found"
            });
        }

        if (!validPassword(req.body.password) || !await bcrypt.compare(req.body.password,userResult.rows[0].password_hash)) {
            await client.query("ROLLBACK");
            return res.status(403).json({message:"Confirm registration details before resending."});
        }
        if (userResult.rows[0].verification_status === "verified") {
            await client.query("ROLLBACK");
            return res.status(400).json({
                message: "Account is already verified"
            });
        }

        const otpResult = await client.query(
            `SELECT *
             FROM account_otp_verifications
             WHERE user_id = $1
             FOR UPDATE`,
            [userId]
        );

        const oldOTP = otpResult.rows[0];

        if (oldOTP) {
            const elapsed =
                (Date.now() - new Date(oldOTP.last_sent_at).getTime()) / 1000;

            if (elapsed < 60) {
                await client.query("ROLLBACK");
                return res.status(429).json({
                    message: `Please wait ${Math.ceil(60 - elapsed)} seconds`
                });
            }

            if (oldOTP.resend_count >= 5) {
                await client.query("ROLLBACK");
                return res.status(429).json({
                    message: "Maximum resend limit reached"
                });
            }
        }

        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(otp, 10);

        if (oldOTP) {
            await client.query(
                `UPDATE account_otp_verifications
                 SET otp_hash = $1,
                     expires_at = NOW() + INTERVAL '5 minutes',
                     attempts = 0,
                     resend_count = resend_count + 1,
                     last_sent_at = NOW(),
                     created_at = NOW(),
                     verified_at = NULL
                 WHERE user_id = $2`,
                [otpHash, userId]
            );
        } else {
            await client.query(
                `INSERT INTO account_otp_verifications
                 (user_id, otp_hash, expires_at, last_sent_at)
                 VALUES ($1, $2, NOW() + INTERVAL '5 minutes', NOW())`,
                [userId, otpHash]
            );
        }

        await client.query("COMMIT");

        const response = {
            message: "New OTP generated successfully"
        };

        if (process.env.NODE_ENV !== "production") response.devOtp = otp;

        return res.status(200).json(response);

    } catch (error) {
        await client.query("ROLLBACK");

        console.error("Resend OTP error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });
    } finally {
        client.release();
    }
};


const requestPasswordReset = async (req, res) => {
    try {
        const email = emailAddress(req.body.email);

        if (!validEmail(email)) {
            return res.status(400).json({
                message: "Email is required"
            });
        }

        const userResult = await db.query(
            `SELECT id
             FROM users
             WHERE lower(email) = $1
               AND verification_status = 'verified'`,
            [email]
        );

        // Do not reveal whether an account exists
        if (userResult.rows.length === 0) {
            return res.status(200).json({
                message: "If the account exists, a reset OTP has been generated."
            });
        }

        const userId = userResult.rows[0].id;

        const otp = crypto.randomInt(100000, 1000000).toString();
        const otpHash = await bcrypt.hash(otp, 10);

        const code = await db.query(
            `INSERT INTO password_reset_otps
             (user_id, otp_hash, expires_at, attempts, last_sent_at, created_at, verified_at)
             VALUES ($1, $2, NOW() + INTERVAL '5 minutes', 0, NOW(), NOW(), NULL)
             ON CONFLICT (user_id)
             DO UPDATE SET
                 otp_hash = EXCLUDED.otp_hash,
                 expires_at = EXCLUDED.expires_at,
                 attempts = 0,
                 last_sent_at = NOW(),
                 created_at = NOW(),
                 verified_at = NULL
             WHERE password_reset_otps.last_sent_at <= NOW() - INTERVAL '60 seconds'`,
            [userId, otpHash]
        );

        // Local interactive demo only. Never write reset codes to redirected service logs.
        if (code.rowCount && process.env.NODE_ENV === "development" && process.stdout.isTTY &&
            process.env.LOCAL_RESET_CONSOLE !== "false") {
            process.stdout.write("[Local demo] Reset code: " + otp + "\n");
        }
        return res.json({ message: "If the account exists, a reset OTP has been generated." });

    } catch (error) {
        console.error("Request password reset error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
};

const resetPassword = async (req, res) => {
    const client = await db.connect();

    try {
        const { otp, newPassword } = req.body;
        const email = emailAddress(req.body.email);

        if (!validEmail(email) || !otp || !newPassword) {
            return res.status(400).json({
                message: "Email, OTP and new password are required"
            });
        }

        if (!/^\d{6}$/.test(String(otp))) {
            return res.status(400).json({
                message: "OTP must be 6 digits"
            });
        }

        if (!validPassword(newPassword)) {
            return res.status(400).json({
                message: "Password must be at least 8 characters and at most 72 bytes"
            });
        }

        await client.query("BEGIN");

        const result = await client.query(
            `SELECT
                u.id AS user_id,
                pr.id AS otp_id,
                pr.otp_hash,
                pr.expires_at,
                pr.attempts
             FROM users u
             JOIN password_reset_otps pr
               ON pr.user_id = u.id
             WHERE lower(u.email) = $1
               AND u.verification_status = 'verified'
               AND pr.verified_at IS NULL
             FOR UPDATE OF pr`,
            [email]
        );

        if (result.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                message: "Invalid or expired OTP"
            });
        }

        const record = result.rows[0];

        if (new Date(record.expires_at) <= new Date()) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                message: "OTP expired. Request a new OTP."
            });
        }

        if (record.attempts >= 5) {
            await client.query("ROLLBACK");

            return res.status(429).json({
                message: "Too many incorrect attempts"
            });
        }

        const matches = await bcrypt.compare(
            String(otp),
            record.otp_hash
        );

        if (!matches) {
            await client.query(
                `UPDATE password_reset_otps
                 SET attempts = attempts + 1
                 WHERE id = $1`,
                [record.otp_id]
            );

            await client.query("COMMIT");

            return res.status(400).json({
                message: "Invalid OTP"
            });
        }

        const passwordHash = await bcrypt.hash(newPassword, 10);

        await client.query(
            `UPDATE users
             SET password_hash = $1,
                 refresh_token = NULL
             WHERE id = $2`,
            [passwordHash, record.user_id]
        );

        await client.query(
            `UPDATE password_reset_otps
             SET verified_at = NOW()
             WHERE id = $1`,
            [record.otp_id]
        );

        await client.query("COMMIT");

        return res.status(200).json({
            message: "Password reset successful. Please login with your new password."
        });

    } catch (error) {
        await client.query("ROLLBACK");

        console.error("Reset password error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });

    } finally {
        client.release();
    }
};


const changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword, confirmPassword } = req.body;

        if (typeof currentPassword !== "string" || !currentPassword || !newPassword ||
            (confirmPassword === undefined && req.method !== "PATCH")) {
            return res.status(400).json({
                message: "All password fields are required"
            });
        }

        if (!validPassword(newPassword)) {
            return res.status(400).json({
                message: "New password must be at least 8 characters and at most 72 bytes"
            });
        }

        if (confirmPassword !== undefined && newPassword !== confirmPassword) {
            return res.status(400).json({
                message: "New password and confirm password do not match"
            });
        }

        if (currentPassword === newPassword) {
            return res.status(400).json({
                message: "New password must be different from current password"
            });
        }

        const userId = req.user.userId;
        const result = await db.query(
            `SELECT password_hash
             FROM users
             WHERE id = $1`,
            [userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        const isMatch = await bcrypt.compare(
            currentPassword,
            result.rows[0].password_hash
        );

        if (!isMatch) {
            return res.status(400).json({
                message: "Current password is incorrect"
            });
        }

        const newPasswordHash = await bcrypt.hash(newPassword, 10);

        const changed = await db.query(
            `UPDATE users SET password_hash = $1, refresh_token = NULL
             WHERE id = $2 AND password_hash = $3`,
            [newPasswordHash, userId, result.rows[0].password_hash]
        );
        if (!changed.rowCount) {
            return res.status(409).json({ message: "Password changed in another request. Sign in again." });
        }

        return res.status(200).json({
            message: "Password changed successfully. Please login again."
        });

    } catch (error) {
        console.error("Change password error:", error.name);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
};



module.exports = {
    register,
    login,
    resetPassword,
    requestPasswordReset,
    resendOTP,
    refreshAccessToken,
    logout,
    verifyAccount,
    changePassword
};
