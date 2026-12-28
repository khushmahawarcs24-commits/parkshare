const { randomUUID } = require("node:crypto");
const db = require("../config/db");
const { positiveId, validWindow } = require("../services/parkingValidation");
const { parkingTimeZone } = require("../services/bookingPass");
const { transaction, bookingHandler, bookingError } = require("../services/bookingTransaction");
const { notifyBooking } = require("../services/notificationService");
const {
    invalidateParkingSearchCache,
} = require("../services/parkingSearchCache");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function bookingInput(body) {
    const { parkingId, vehicleId, date, startTime, endTime, requestKey } = body;
    if (body.extensionOf !== undefined && !positiveId(body.extensionOf) || !positiveId(parkingId) || !positiveId(vehicleId) || !validWindow(date, startTime, endTime) ||
        requestKey !== undefined && (typeof requestKey !== "string" || !uuid.test(requestKey))) {
        throw bookingError(400, "Choose a parking space, date, valid time window and vehicle.");
    }
    return { extensionOf: body.extensionOf ? Number(body.extensionOf) : null, parkingId: Number(parkingId), vehicleId: Number(vehicleId), date, startTime, endTime, requestKey };
}

async function quote(client, seeker, values, lock = false) {
    const { parkingId, vehicleId, date, startTime, endTime } = values;
    if (values.extensionOf) {
        const original=await client.query(
            `SELECT listing_snapshot FROM bookings WHERE id=$1 AND seeker_id=$2 AND parking_space_id=$3 AND vehicle_id=$4
             AND date=$5 AND end_time=$6 AND status='ACTIVE' AND extension_of IS NULL` + (lock?" FOR UPDATE":""),
            [values.extensionOf,seeker,parkingId,vehicleId,date,startTime]);
        if (!original.rowCount) throw bookingError(409,"Refresh the active booking before extending.");
        values.originalAddress=original.rows[0].listing_snapshot?.address;
    }
    const account = await client.query("SELECT id FROM users WHERE id = $1 AND account_status = 'ACTIVE'" +
        (lock ? " FOR SHARE" : ""), [seeker]);
    if (!account.rowCount) throw bookingError(403, "Your account is not eligible to make bookings.");
    const { rows: [vehicle] } = await client.query(
        "SELECT vehicle_type, vehicle_number FROM vehicles WHERE id = $1 AND user_id = $2" +
        (lock ? " FOR KEY SHARE" : ""), [vehicleId, seeker]
    );
    if (!vehicle) throw bookingError(400, "Select a vehicle you own.");

    const { rows: [parking] } = await client.query(
        `SELECT ps.id, ps.title, ps.address, ps.owner_id, ps.price_per_hour, ps.capacity, ps.vehicle_types,
                ps.approval_status, ps.is_available, ps.admin_deactivated_at, u.account_status AS owner_status
         FROM parking_spaces ps JOIN users u ON u.id = ps.owner_id WHERE ps.id = $1 AND ps.archived_at IS NULL` + (lock ? " FOR UPDATE OF ps FOR SHARE OF u" : ""), [parkingId]
    );
    if (!parking) throw bookingError(404, "Parking listing not found.");
    if (values.originalAddress && values.originalAddress!==parking.address) throw bookingError(409,"Listing address changed. Contact the owner before extending.");
    if (parking.owner_id === seeker) throw bookingError(400, "You cannot book your own parking space.");
    if (parking.approval_status !== "APPROVED" || !parking.is_available || parking.admin_deactivated_at || parking.owner_status !== "ACTIVE") {
        throw bookingError(409, "This listing is currently unavailable.");
    }
    if (!parking.vehicle_types.includes(vehicle.vehicle_type === "scooter" ? "bike" : vehicle.vehicle_type)) {
        throw bookingError(400, "This listing does not support your vehicle type.");
    }

    const { rows: [availability] } = await client.query(
        `SELECT ($2::date + $3::time) AT TIME ZONE $5 > clock_timestamp() AS future,
                ROUND(EXTRACT(EPOCH FROM ($4::time - $3::time)))::int AS seconds,
                EXISTS (SELECT 1 FROM availability_slots WHERE parking_space_id = $1 AND date = $2 AND status = 'open'
                    AND start_time <= $3 AND end_time >= $4) AND NOT EXISTS (
                    SELECT 1 FROM availability_slots WHERE parking_space_id = $1 AND date = $2 AND status = 'blocked'
                    AND start_time < $4 AND end_time > $3) AS open,
                parking_effective_load($1, $2, $3, $4, $5) AS load,
                EXISTS (SELECT 1 FROM bookings WHERE seeker_id = $6 AND date = $2 AND start_time < $4 AND end_time > $3
                    AND (status IN ('CONFIRMED','ACTIVE','CANCELLATION_PENDING')
                        OR status = 'PENDING_PAYMENT' AND (expires_at IS NULL OR expires_at > clock_timestamp()))) AS overlap`,
        [parkingId, date, startTime, endTime, parkingTimeZone, seeker]
    );
    if (!availability.future) throw bookingError(400, "Choose a start time in the future.");
    if (availability.overlap) throw bookingError(409, "You already have a booking that overlaps this time.");
    if (!availability.open || availability.load >= parking.capacity) {
        throw bookingError(409, "Parking is unavailable for this time window.");
    }
    const hours = Math.ceil(availability.seconds / 3600);
    const amount = (Math.round(Number(parking.price_per_hour) * 100) * hours / 100).toFixed(2);
    return { parking_id: parking.id, parking_title: parking.title, address: parking.address, owner_id: parking.owner_id,
        date, startTime, endTime, vehicle_number: vehicle.vehicle_number, price_per_hour: parking.price_per_hour,
        billable_hours: hours, amount, available_spaces: parking.capacity - availability.load, currency: "INR" };
}

const getBookingQuote = bookingHandler(async (req, res) => {
    const summary = await quote(db, req.user.userId, bookingInput(req.body));
    return res.json({ summary });
});

const createBooking = bookingHandler(async (req, res) => {
    const seeker = req.user.userId;
    const values = bookingInput(req.body);
    const result = await transaction(async client => {
        // Lock per customer before locking the listing. This also serializes retries across listings.
        await client.query("SELECT pg_advisory_xact_lock(17827, $1::integer)", [seeker]);
        if (values.requestKey) {
            const { rows: [existing] } = await client.query(
                `SELECT id, status, amount, expires_at, (parking_space_id = $3 AND vehicle_id = $4
                  AND date = $5 AND start_time = $6 AND end_time = $7 AND extension_of IS NOT DISTINCT FROM $8::integer) AS same_request
                 FROM bookings WHERE seeker_id = $1 AND request_key = $2`,
                [seeker, values.requestKey, values.parkingId, values.vehicleId, values.date, values.startTime, values.endTime, values.extensionOf]
            );
            if (existing) {
                if (!existing.same_request) throw bookingError(409, "This booking request ID was already used.");
                return { booking: existing, replay: true };
            }
        }
        const holds = await client.query(
            "SELECT 1 FROM bookings WHERE seeker_id=$1 AND status='PENDING_PAYMENT' AND expires_at>now() LIMIT 3", [seeker]);
        if (holds.rowCount >= 3) throw bookingError(429,"Finish or cancel an unpaid reservation first.");
        const summary = await quote(client, seeker, values, true);
        if (req.body.expectedAmount !== undefined && String(req.body.expectedAmount) !== summary.amount) {
            throw bookingError(409, "The parking price changed. Review the booking again before paying.");
        }
        const { rows: [booking] } = await client.query(
            `INSERT INTO bookings (seeker_id, parking_space_id, vehicle_id, date, start_time, end_time,
                    amount, status, expires_at, request_key, pass_nonce, vehicle_number_snapshot,extension_of)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING_PAYMENT',
                LEAST(clock_timestamp() + interval '10 minutes', ($4::date + $5::time) AT TIME ZONE $10) AT TIME ZONE current_setting('TimeZone'),
                $8,$9,$11,$12)
             RETURNING id, status, amount, expires_at`,
            [seeker, values.parkingId, values.vehicleId, values.date, values.startTime, values.endTime, summary.amount,
                values.requestKey ?? null, randomUUID(), parkingTimeZone, summary.vehicle_number,values.extensionOf]
        );
        await notifyBooking(client, booking.id, "held", [
            [seeker, "BOOKING_CREATED", "Booking held", `Complete payment for booking #${booking.id} before the hold expires.`],
            [summary.owner_id, "NEW_BOOKING_RECEIVED", "New booking received", `Booking #${booking.id} is awaiting payment.`]
        ]);
        return { booking, replay: false };
    });
    if (!result.replay) await invalidateParkingSearchCache();
    return res.status(result.replay ? 200 : 201).json({ booking: result.booking });
});

module.exports = { createBooking, getBookingQuote };
