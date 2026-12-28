const Razorpay = require("razorpay");
const { bookingError } = require("../services/bookingTransaction");

function testCredentials() {
    const key_id = process.env.RAZORPAY_KEY_ID?.trim();
    const key_secret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!key_id?.startsWith("rzp_test_") || !key_secret) {
        throw bookingError(503, "Configure Razorpay Test Mode credentials on the backend.");
    }
    return { key_id, key_secret };
}

function getRazorpay() { return new Razorpay(testCredentials()); }

async function razorpayRequest(path, { method = "GET", body, headers = {} } = {}) {
    const { key_id, key_secret } = testCredentials();
    let response;
    try {
        response = await fetch("https://api.razorpay.com/v1" + path, {
            method,
            headers: { Authorization: "Basic " + Buffer.from(key_id + ":" + key_secret).toString("base64"),
                ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(10000)
        });
    } catch {
        throw bookingError(502, "Razorpay Test Mode is temporarily unavailable.");
    }
    if (!response.ok) throw bookingError(502, "Razorpay Test Mode could not complete the request.");
    return response.json();
}

module.exports = getRazorpay;
module.exports.testCredentials = testCredentials;
module.exports.request = razorpayRequest;
