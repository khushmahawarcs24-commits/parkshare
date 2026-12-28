const { createHmac, createHash, timingSafeEqual } = require("node:crypto");
const jwt = require("jsonwebtoken");

const parkingTimeZone = process.env.PARKSHARE_TIME_ZONE || "Asia/Kolkata";

function otpFor(booking) {
    const digest = createHmac("sha256", process.env.JWT_SECRET)
        .update(`parkshare-booking-otp:${booking.id}:${booking.pass_nonce}`).digest();
    return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

function equalHex(actual, expected) {
    return typeof actual === "string" && /^[0-9a-f]{64}$/i.test(actual) &&
        timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

function validOtp(booking, otp) {
    const hash = value => createHash("sha256").update(value).digest("hex");
    const candidate = hash(otp);
    return booking.pass_nonce && equalHex(candidate, hash(otpFor(booking))) ||
        booking.checkin_otp && equalHex(booking.checkin_otp, candidate);
}

function qrFor(booking) {
    return jwt.sign({ purpose: "parking-entry", id: booking.id, nonce: booking.pass_nonce },
        process.env.JWT_SECRET, { noTimestamp: true });
}

function readQr(token) {
    if (typeof token !== "string" || token.length > 1024) return null;
    try {
        const pass = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
        return pass.purpose === "parking-entry" && Number.isInteger(pass.id) ? pass : null;
    } catch { return null; }
}

module.exports = { parkingTimeZone, otpFor, equalHex, validOtp, qrFor, readQr };
