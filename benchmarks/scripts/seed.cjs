const os = require("node:os");
const { connectBenchmark, hasSeed, fail, writeJson, reportPath } = require("./common.cjs");

const profiles = {
    small: { users: 300, spaces: 100, slots: 500, bookings: 1000, payments: 500, reviews: 200 },
    medium: { users: 1100, spaces: 1000, slots: 5000, bookings: 10000, payments: 5000, reviews: 2000 },
    large: { users: 5500, spaces: 5000, slots: 25000, bookings: 50000, payments: 25000, reviews: 10000 },
    full: { users: 10000, spaces: 10000, slots: 50000, bookings: 100000, payments: 50000, reviews: 20000 },
};
const args = new Set(process.argv.slice(2));
const option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const profile = option("profile") || "small";
if (!profiles[profile]) fail(`Unknown profile '${profile}'. Choose small, medium, or full.`);
if (args.has("--allow-large") && os.freemem() < 3 * 1024 ** 3) {
    fail("Large profile requires at least 3 GiB free host RAM; current free RAM is below that guard.");
}
if (["large","full"].includes(profile) && !args.has("--allow-large")) fail(`${profile} profile requires --allow-large and at least 3 GiB free host RAM.`);
const sizes = profiles[profile];
const owners = Math.max(1, Math.floor(sizes.users * 0.2));
const seekers = sizes.users - owners;

function q(sizes) {
    return `
INSERT INTO users(id,name,email,phone,password_hash,role,verification_status,account_status,refresh_token,bio,created_at)
SELECT g, 'Benchmark User '||g, 'bench-'||g||'@benchmark.parkshare.invalid',
       '+1555'||lpad(g::text,7,'0'), 'benchmark-only-not-a-login-hash',
       CASE WHEN g <= ${owners} THEN 'owner' ELSE 'seeker' END, 'verified', 'ACTIVE',
       'bench-refresh-'||g, 'Synthetic benchmark account', now() - (g%365)*interval '1 day'
FROM generate_series(1,${sizes.users}) AS g;

INSERT INTO vehicles(id,user_id,vehicle_number,vehicle_type,created_at)
SELECT g, ${owners}+g, 'BENCH-'||lpad(g::text,7,'0'), CASE WHEN g%3=0 THEN 'bike' ELSE 'car' END,
       now() - (g%180)*interval '1 day'
FROM generate_series(1,${seekers}) AS g;

INSERT INTO parking_spaces(id,owner_id,title,description,address,latitude,longitude,price_per_hour,is_available,photos,approval_status,capacity,vehicle_types,created_at)
SELECT g, 1+((g-1)%${owners}), 'Benchmark Space '||g, 'Synthetic local performance fixture',
       'Benchmark district '||((g-1)%20+1),
       CASE WHEN g%10<7 THEN 12.9716 + (((g*7919)%10000)-5000)/100000.0 ELSE -55 + ((g*37)%110) END,
       CASE WHEN g%10<7 THEN 77.5946 + (((g*3571)%10000)-5000)/100000.0 ELSE -170 + ((g*61)%340) END,
       40 + ((g*13)%960), true, ARRAY[]::text[], 'APPROVED', 1+(g%10),
       CASE WHEN g%2=0 THEN ARRAY['car','bike']::text[] ELSE ARRAY['car']::text[] END,
       now() - (g%365)*interval '1 day'
FROM generate_series(1,${sizes.spaces}) AS g;

INSERT INTO availability_slots(id,parking_space_id,date,start_time,end_time,status,source,created_at)
SELECT g, 1+((g-1)%${sizes.spaces}), CURRENT_DATE + 1 + ((g-1)%30),
       make_time(7+((g-1)%11),0,0), make_time(9+((g-1)%11),0,0),
       CASE WHEN g%17=0 THEN 'blocked' ELSE 'open' END, 'manual',
       now() - (g%45)*interval '1 day'
FROM generate_series(1,${sizes.slots}) AS g;

INSERT INTO bookings(id,seeker_id,parking_space_id,vehicle_id,date,start_time,end_time,amount,status,expires_at,created_at,listing_snapshot,vehicle_number_snapshot)
SELECT g,
       ${owners}+1+((g-1)%${seekers}), 1+((g-1)%${sizes.spaces}), 1+((g-1)%${seekers}),
       CASE WHEN g<=${sizes.reviews} THEN CURRENT_DATE-1-((g-1)%180)
            WHEN g%13=0 THEN CURRENT_DATE+1+((g-1)%30)
            WHEN g%17=0 OR g%19=0 OR g%29=0 THEN CURRENT_DATE-1-((g-1)%180)
            WHEN g%5=0 THEN CURRENT_DATE+1+((g-1)%30)
            WHEN g%7=0 THEN CURRENT_DATE
            WHEN g%11=0 THEN CURRENT_DATE+1+((g-1)%30)
            ELSE CURRENT_DATE-1-((g-1)%180) END,
       make_time(7+((g-1)%11),0,0), make_time(8+((g-1)%11),0,0),
       (40 + (((g-1)%${sizes.spaces})*13%960))::numeric(10,2),
       CASE WHEN g<=${sizes.reviews} THEN 'COMPLETED'
            WHEN g%13=0 THEN 'PAYMENT_FAILED' WHEN g%17=0 THEN 'EXPIRED'
            WHEN g%19=0 THEN 'CANCELLED' WHEN g%29=0 THEN 'NO_SHOW'
            WHEN g%5=0 THEN 'CONFIRMED' WHEN g%7=0 THEN 'ACTIVE'
            WHEN g%11=0 THEN 'PENDING_PAYMENT' ELSE 'COMPLETED' END,
       CASE WHEN g%11=0 AND g%13<>0 AND g%17<>0 AND g%19<>0 AND g%29<>0 AND g%5<>0 AND g%7<>0 THEN now()+interval '15 minutes' ELSE NULL END,
       CASE WHEN g%11=0 AND g%13<>0 AND g%17<>0 AND g%19<>0 AND g%29<>0 AND g%5<>0 AND g%7<>0 THEN now()-interval '5 minutes'
            WHEN g%5=0 OR g%7=0 THEN now()-interval '1 hour' ELSE now()-(g%180)*interval '1 day' END, '{}'::jsonb,
       'BENCH-'||lpad((1+((g-1)%${seekers}))::text,7,'0')
FROM generate_series(1,${sizes.bookings}) AS g;

INSERT INTO payments(id,booking_id,amount,status,payment_method,transaction_id,razorpay_order_id,razorpay_payment_id,refund_status,refund_amount,refunded_at,created_at)
SELECT g, b.id, b.amount,
       CASE WHEN b.status IN ('PAYMENT_FAILED','EXPIRED','NO_SHOW') THEN 'FAILED'
            WHEN b.status='PENDING_PAYMENT' THEN 'PENDING'
            WHEN b.status='CANCELLED' AND g%23=0 THEN 'REFUNDED'
            WHEN b.status='CANCELLED' THEN 'FAILED' ELSE 'SUCCESS' END,
       'SYNTHETIC', 'bench-tx-'||g, 'order_bench_'||g,
       CASE WHEN b.status IN ('PAYMENT_FAILED','EXPIRED','NO_SHOW','PENDING_PAYMENT') OR b.status='CANCELLED' AND g%23<>0 THEN NULL ELSE 'pay_bench_'||g END,
       CASE WHEN b.status='CANCELLED' AND g%23=0 THEN 'PROCESSED' ELSE 'NOT_REQUESTED' END,
       CASE WHEN b.status='CANCELLED' AND g%23=0 THEN b.amount ELSE NULL END,
       CASE WHEN b.status='CANCELLED' AND g%23=0 THEN now()-(g%90)*interval '1 day' ELSE NULL END,
       now()-(g%180)*interval '1 day'
FROM generate_series(1,${sizes.payments}) AS g
JOIN bookings b ON b.id=1+(((g-1)*2)%${sizes.bookings});

INSERT INTO reviews(id,booking_id,seeker_id,parking_space_id,rating,comment,created_at)
SELECT g, b.id, b.seeker_id, b.parking_space_id, 1+(g%5), 'Synthetic benchmark review', b.created_at+interval '1 day'
FROM generate_series(1,${sizes.reviews}) AS g JOIN bookings b ON b.id=g;
`;
}

async function deleteSynthetic(pool) {
    await pool.query(`
        CREATE TEMP TABLE bench_seed_bookings ON COMMIT DROP AS
        SELECT b.id FROM bookings b
        WHERE b.seeker_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')
           OR b.parking_space_id IN (SELECT p.id FROM parking_spaces p JOIN users u ON u.id=p.owner_id
                                     WHERE u.email LIKE 'bench-%@benchmark.parkshare.invalid');
        CREATE TEMP TABLE bench_seed_payments ON COMMIT DROP AS
        SELECT id FROM payments WHERE booking_id IN (SELECT id FROM bench_seed_bookings);
        DELETE FROM notifications WHERE booking_id IN (SELECT id FROM bench_seed_bookings);
        DELETE FROM reviews WHERE booking_id IN (SELECT id FROM bench_seed_bookings)
            OR seeker_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid');
        DELETE FROM refund_requests WHERE booking_id IN (SELECT id FROM bench_seed_bookings)
            OR payment_id IN (SELECT id FROM bench_seed_payments);
        DELETE FROM razorpay_payment_attempts WHERE payment_id IN (SELECT id FROM bench_seed_payments);
        DELETE FROM payments WHERE id IN (SELECT id FROM bench_seed_payments);
        DELETE FROM bookings WHERE id IN (SELECT id FROM bench_seed_bookings);
        DELETE FROM availability_slots WHERE parking_space_id IN
            (SELECT p.id FROM parking_spaces p JOIN users u ON u.id=p.owner_id WHERE u.email LIKE 'bench-%@benchmark.parkshare.invalid');
        DELETE FROM parking_images WHERE parking_space_id IN
            (SELECT p.id FROM parking_spaces p JOIN users u ON u.id=p.owner_id WHERE u.email LIKE 'bench-%@benchmark.parkshare.invalid');
        DELETE FROM vehicles WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid');
        DELETE FROM parking_spaces WHERE owner_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid');
        DELETE FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid';
        DELETE FROM benchmark_seed_runs;
    `);
}

(async () => {
    const pool = await connectBenchmark();
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("CREATE TABLE IF NOT EXISTS benchmark_seed_runs (id bigserial primary key, profile text not null, seed integer not null, counts jsonb not null, created_at timestamptz not null default now())");
        if (await hasSeed(client)) {
            if (!args.has("--reset")) fail("Synthetic data already exists. Re-run with --reset to replace only benchmark-prefixed rows.");
            await deleteSynthetic(client);
        } else if (args.has("--reset")) {
            await client.query("DELETE FROM benchmark_seed_runs");
        }
        const {rows:[existing]}=await client.query(`SELECT
          (SELECT count(*)::int FROM users) AS users,(SELECT count(*)::int FROM parking_spaces) AS spaces,
          (SELECT count(*)::int FROM availability_slots) AS slots,(SELECT count(*)::int FROM bookings) AS bookings,
          (SELECT count(*)::int FROM payments) AS payments,(SELECT count(*)::int FROM reviews) AS reviews`);
        if(Object.values(existing).some(count=>Number(count)>0)) fail("Non-benchmark application rows exist. Seed refused to avoid changing user-created local data; use a fresh benchmark volume.");
        await client.query("SELECT setseed(0.20261227)");
        await client.query(q(sizes));
        for (const table of ["users", "vehicles", "parking_spaces", "availability_slots", "bookings", "payments", "reviews"]) {
            await client.query(`SELECT setval(pg_get_serial_sequence('public.${table}','id'), COALESCE((SELECT max(id) FROM public.${table}),1), true)`);
        }
        const counts = {};
        for (const [table, target] of Object.entries({ users: sizes.users, parking_spaces: sizes.spaces, availability_slots: sizes.slots,
            bookings: sizes.bookings, payments: sizes.payments, reviews: sizes.reviews })) {
            const { rows: [row] } = await client.query(`SELECT count(*)::int AS count FROM ${table} WHERE ${table === "users" ? "email LIKE 'bench-%@benchmark.parkshare.invalid'" : table === "parking_spaces" ? "owner_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')" : table === "availability_slots" ? "parking_space_id IN (SELECT id FROM parking_spaces WHERE owner_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid'))" : table === "bookings" ? "seeker_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')" : table === "payments" ? "booking_id IN (SELECT id FROM bookings WHERE seeker_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid'))" : table === "reviews" ? "seeker_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')" : "user_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')"}`);
            counts[table] = { actual: row.count, target, pass: row.count === target };
            if (!counts[table].pass) fail(`Inserted count mismatch for ${table}: expected ${target}, observed ${row.count}.`);
        }
        await client.query("INSERT INTO benchmark_seed_runs(profile,seed,counts) VALUES ($1,$2,$3)", [profile, 20261227, counts]);
        await client.query("COMMIT");
        const file = reportPath(`seed-${profile}`);
        writeJson(file, { status: "PASSED", profile, deterministicSeed: 20261227, generatedAt: new Date().toISOString(), counts,
            distribution: { denseGeography: "70% Bengaluru-centered", sparseGeography: "30% broad deterministic coordinates" },
            note: "Synthetic records only; no provider/email/SMS calls." });
        console.log(`Seed PASSED (${profile}). Actual rows: ${Object.entries(counts).map(([k,v])=>`${k}=${v.actual}`).join(", ")}`);
        console.log(`Result: ${file}`);
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally { client.release(); await pool.end(); }
})().catch(error => { console.error(`Seed failed or blocked (${error.code || error.name}).`); process.exitCode = 1; });
