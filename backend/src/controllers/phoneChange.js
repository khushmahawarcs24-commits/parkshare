const { randomInt } = require("node:crypto");
const bcrypt = require("bcrypt");
const { transaction, bookingHandler, bookingError } = require("../services/bookingTransaction");
const { sessionId } = require("../services/authSession");
const { validPhone } = require("../services/accountValidation");

module.exports = bookingHandler(async (req,res) => {
    const {userId, sid} = req.user;
    const {phone, otp} = req.body;
    if (!validPhone(phone) || (otp !== undefined && (typeof otp !== "string" || !/^\d{6}$/.test(otp))))
        throw bookingError(400,"Enter a valid phone number and six-digit code.");
    const number = phone.trim();
    res.set("Cache-Control","no-store");
    try {
        const result = await transaction(async client => {
            const {rows:[user]} = await client.query(
                "SELECT phone,refresh_token FROM users WHERE id=$1 AND account_status='ACTIVE' FOR UPDATE",[userId]);
            if (!user?.refresh_token || sessionId(user.refresh_token)!==sid)
                throw bookingError(401,"Sign in again.");
            if (number===user.phone) throw bookingError(400,"Enter a different number.");
            if (otp === undefined) {
                if (process.env.NODE_ENV === "production") throw bookingError(503,"Phone delivery is unavailable.");
                const code = String(randomInt(100000,1000000));
                const saved = await client.query(
                    `INSERT INTO phone_changes(user_id,phone,session_id,code_hash) VALUES ($1,$2,$3,$4)
                     ON CONFLICT(user_id) DO UPDATE SET phone=$2,session_id=$3,code_hash=$4,attempts=0,sent_at=now()
                     WHERE phone_changes.sent_at <= now()-interval '60 seconds'`,
                    [userId,number,sid,await bcrypt.hash(code,10)]);
                if (!saved.rowCount) throw bookingError(429,"Wait a minute before requesting another code.");
                return {devOtp:code};
            }
            const {rows:[change]} = await client.query(
                `SELECT code_hash FROM phone_changes WHERE user_id=$1 AND phone=$2 AND session_id=$3
                 AND attempts<5 AND sent_at>clock_timestamp()-interval '5 minutes' FOR UPDATE`,[userId,number,sid]);
            if (!change) throw bookingError(400,"Request a fresh code.");
            if (!await bcrypt.compare(otp,change.code_hash)) {
                await client.query("UPDATE phone_changes SET attempts=attempts+1 WHERE user_id=$1",[userId]);
                return null;
            }
            await client.query("UPDATE users SET phone=$2 WHERE id=$1",[userId,number]);
            await client.query("DELETE FROM phone_changes WHERE user_id=$1",[userId]);
            return {phone:number};
        });
        if (!result) throw bookingError(400,"Incorrect code.");
        return res.json(result);
    } catch (error) {
        if (error.code==="23505") throw bookingError(409,"That number is already registered.");
        throw error;
    }
});
