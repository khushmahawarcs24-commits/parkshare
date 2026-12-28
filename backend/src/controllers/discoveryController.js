const db = require("../config/db");
const { positiveId, validWindow, validDate } = require("../services/parkingValidation");
const crypto = require("node:crypto");
const redisClient = require("../config/redis");
const {
    getParkingSearchCacheVersion,
    shouldCacheSearchResult,
} = require("../services/parkingSearchCache");

function numberParam(value, min, max, fallback) {
    if (value === undefined || value === "") return fallback;
    if (typeof value !== "string" || !value.trim()) return NaN;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : NaN;
}

// Keep the same window semantics and peak-load calculation used at booking time.
const { parkingTimeZone } = require("../services/bookingPass");
const availability = zone => `CASE WHEN p.is_available AND EXISTS (
    SELECT 1 FROM availability_slots s
    WHERE s.parking_space_id = p.id AND s.date = $1 AND s.status = 'open'
      AND s.start_time <= $2 AND s.end_time >= $3
) AND NOT EXISTS (
    SELECT 1 FROM availability_slots s
    WHERE s.parking_space_id = p.id AND s.date = $1 AND s.status = 'blocked'
      AND s.start_time < $3 AND s.end_time > $2
) THEN GREATEST(p.capacity - parking_effective_load(p.id, $1, $2, $3, ${zone}), 0) ELSE 0 END`;

async function searchParking(req, res) {
    const { date, startTime, endTime, vehicleType, availableOnly = "true", sort = "nearest" } = req.query;
    const lat = numberParam(req.query.latitude, -90, 90, NaN);
    const lng = numberParam(req.query.longitude, -180, 180, NaN);
    const radius = numberParam(req.query.radius, 0.1, 100, 5);
    const min = numberParam(req.query.minPrice, 0, 999999.99, 0);
    const max = numberParam(req.query.maxPrice, 0, 999999.99, 999999.99);
    const rawIds = req.query.ids;
    const ids = typeof rawIds === "string" ? [...new Set(rawIds.split(","))] : null;

    if (![lat, lng, radius, min, max].every(Number.isFinite) || min > max ||
        !validWindow(date, startTime, endTime) || vehicleType !== undefined && !["car", "bike"].includes(vehicleType) ||
        !["true", "false"].includes(availableOnly) || !["nearest", "cheapest"].includes(sort) ||
        rawIds !== undefined && (!ids || ids.length > 3 || !ids.every(positiveId))) {
        return res.status(400).json({ message: "Enter a valid destination, date, time range, vehicle type, price range and distance." });
    }

    const cacheParams = {
    date,
    startTime,
    endTime,
    latitude: lat,
    longitude: lng,
    radius,
    minPrice: min,
    maxPrice: max,
    vehicleType: vehicleType ?? null,
    availableOnly,
    sort,
    ids: ids ? [...ids].sort() : null,
};
    const cacheVersion = await getParkingSearchCacheVersion();
    const cacheDigest = cacheVersion === null ? null :
        crypto.createHash("sha256").update(JSON.stringify(cacheParams)).digest("hex");
    const cacheKey = cacheDigest === null ? null :
        `parkshare:cache:parking-search:${cacheVersion}:${cacheDigest}`;
    const cacheAdmissionKey = cacheDigest === null ? null :
        `parkshare:cache:parking-search-admission:${cacheVersion}:${cacheDigest}`;
    let cacheWriteAllowed = false;

    if (cacheKey) {
        try {
            const cached = await redisClient.get(cacheKey);
            if (cached) {
                res.set("X-Cache", "HIT");
                return res.json(JSON.parse(cached));
            }
        } catch (error) {
            console.error("Parking search cache read failed:", error.name);
        }
        res.set("X-Cache", "MISS");
        // Retain result payloads only for queries seen more than once in the
        // normal cache window. Unique location searches otherwise create many
        // short-lived, large Redis values without producing cache hits.
        cacheWriteAllowed = await shouldCacheSearchResult(redisClient, cacheAdmissionKey);
    } else {
        res.set("X-Cache", "BYPASS");
    }


    const { rows } = await db.query(
        `WITH nearby AS MATERIALIZED (
            SELECT p.*, u.name AS owner_name,
                6371 * acos(LEAST(1, GREATEST(-1,
                    sin(radians($4)) * sin(radians(p.latitude)) +
                    cos(radians($4)) * cos(radians(p.latitude)) * cos(radians(p.longitude) - radians($5))
                ))) AS distance_km
            FROM parking_spaces p JOIN users u ON u.id = p.owner_id
            WHERE p.archived_at IS NULL AND p.approval_status = 'APPROVED' AND p.is_available
              AND p.admin_deactivated_at IS NULL AND u.account_status = 'ACTIVE'
              AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL
              AND p.price_per_hour BETWEEN $7 AND $8
              AND ($9::text IS NULL OR $9 = ANY(p.vehicle_types))
              AND ($10::int[] IS NULL OR p.id = ANY($10))
         ), matches AS MATERIALIZED (
            SELECT p.id, p.owner_id, p.owner_name, p.title, p.description, p.address, p.latitude, p.longitude,
                   p.price_per_hour, p.capacity, p.vehicle_types, p.photos, p.is_available, p.distance_km,
                   ${availability("$13")} AS available_slots
            FROM nearby p WHERE p.distance_km <= $6
         )
         SELECT * FROM matches WHERE (NOT $11::boolean OR available_slots > 0)
         ORDER BY CASE WHEN $12 = 'cheapest' THEN price_per_hour END, distance_km, id
         LIMIT 100`,
        [date, startTime, endTime, lat, lng, radius, min, max, vehicleType ?? null, ids, availableOnly === "true", sort,parkingTimeZone]
    );
    const payload = { parkings: rows };

    if (cacheKey && cacheWriteAllowed) {
        try {
            await redisClient.set(cacheKey, JSON.stringify(payload), { EX: 10 });
        } catch (error) {
            console.error("Parking search cache write failed:", error.name);
        }
    }

    return res.json(payload);
}

async function getParkingSchedule(req, res) {
    const { date, startTime, endTime } = req.query;
    if (!positiveId(req.params.id) || date !== undefined && !validDate(date) ||
        (startTime !== undefined || endTime !== undefined) && !validWindow(date, startTime, endTime)) {
        return res.status(400).json({ message: "Enter a valid parking ID, date and time range." });
    }
    const id = Number(req.params.id);
    const { rows: [listing] } = await db.query(
        `SELECT p.id FROM parking_spaces p JOIN users u ON u.id = p.owner_id
         WHERE p.id = $1 AND p.is_available AND p.archived_at IS NULL AND p.approval_status = 'APPROVED'
           AND p.admin_deactivated_at IS NULL AND u.account_status = 'ACTIVE'`, [id]
    );
    if (!listing) return res.status(404).json({ message: "Parking space not found." });

    const { rows: [schedule] } = await db.query(
        `WITH listing AS (
            SELECT p.id, p.capacity, p.is_available FROM parking_spaces p JOIN users u ON u.id = p.owner_id
            WHERE p.id = $4 AND p.archived_at IS NULL AND p.approval_status = 'APPROVED'
              AND p.admin_deactivated_at IS NULL AND u.account_status = 'ACTIVE'
        ), slots AS (
            SELECT s.date, s.start_time, s.end_time, s.status FROM availability_slots s
            JOIN listing p ON p.id = s.parking_space_id AND p.is_available
            WHERE s.date BETWEEN GREATEST(COALESCE($1::date, CURRENT_DATE), CURRENT_DATE)
                            AND GREATEST(COALESCE($1::date, CURRENT_DATE), CURRENT_DATE) + 13
        ), reservations AS (
            SELECT b.date, b.start_time, b.end_time FROM bookings b
            WHERE b.parking_space_id = $4 AND b.status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE','CANCELLATION_PENDING')
              AND b.date IN (SELECT date FROM slots)
        ), boundaries AS (
            SELECT date, start_time AS point FROM slots UNION SELECT date, end_time FROM slots
            UNION SELECT date, start_time FROM reservations UNION SELECT date, end_time FROM reservations
        ), segments AS (
            SELECT date, point AS start_time, LEAD(point) OVER (PARTITION BY date ORDER BY point) AS end_time
            FROM boundaries
        ), availability_segments AS (
            SELECT i.date, i.start_time, i.end_time, p.capacity - parking_effective_load(p.id, i.date, i.start_time, i.end_time,$5) AS available_slots
            FROM segments i CROSS JOIN listing p
            WHERE i.end_time IS NOT NULL
              AND EXISTS (SELECT 1 FROM slots s WHERE s.date = i.date AND s.status = 'open'
                          AND s.start_time <= i.start_time AND s.end_time >= i.end_time)
              AND NOT EXISTS (SELECT 1 FROM slots s WHERE s.date = i.date AND s.status = 'blocked'
                              AND s.start_time < i.end_time AND s.end_time > i.start_time)
        )
        SELECT COALESCE((SELECT json_agg(a ORDER BY a.date, a.start_time) FROM availability_segments a WHERE a.available_slots > 0), '[]') AS slots,
            CASE WHEN $2::time IS NOT NULL THEN (SELECT ${availability("$5")} FROM listing p) END AS available_slots`,
        [date ?? null, startTime ?? null, endTime ?? null, id,parkingTimeZone]
    );
    return res.json(schedule);
}

module.exports = { searchParking, getParkingSchedule };
