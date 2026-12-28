const { connectBenchmark, reportPath, writeJson } = require("./common.cjs");
const date = new Date(); date.setUTCDate(date.getUTCDate()+2);
const day = date.toISOString().slice(0,10);

const workloads = {
    nearby_search: {
        params: [day,"10:00","11:00",12.9716,77.5946,5,0,999999.99,null,null,true,"Asia/Kolkata"],
        sql: `WITH nearby AS MATERIALIZED (
          SELECT p.*,u.name AS owner_name,6371*acos(LEAST(1,GREATEST(-1,
            sin(radians($4::double precision))*sin(radians(p.latitude::double precision))+cos(radians($4::double precision))*cos(radians(p.latitude::double precision))*cos(radians(p.longitude::double precision)-radians($5::double precision))))) AS distance_km
          FROM parking_spaces p JOIN users u ON u.id=p.owner_id
          WHERE p.archived_at IS NULL AND p.approval_status='APPROVED' AND p.is_available AND p.admin_deactivated_at IS NULL
            AND u.account_status='ACTIVE' AND p.latitude IS NOT NULL AND p.longitude IS NOT NULL AND p.price_per_hour BETWEEN $7::numeric AND $8::numeric
            AND ($9::text IS NULL OR $9::text=ANY(p.vehicle_types)) AND ($10::int[] IS NULL OR p.id=ANY($10::int[]))),
        matches AS MATERIALIZED (
          SELECT p.id,p.owner_id,p.owner_name,p.title,p.address,p.latitude,p.longitude,p.price_per_hour,p.capacity,p.vehicle_types,
            p.distance_km,
            CASE WHEN p.is_available AND EXISTS(SELECT 1 FROM availability_slots s WHERE s.parking_space_id=p.id AND s.date=$1::date AND s.status='open' AND s.start_time<=$2::time AND s.end_time>=$3::time)
              AND NOT EXISTS(SELECT 1 FROM availability_slots s WHERE s.parking_space_id=p.id AND s.date=$1::date AND s.status='blocked' AND s.start_time<$3::time AND s.end_time>$2::time)
              THEN GREATEST(p.capacity-parking_effective_load(p.id,$1::date,$2::time,$3::time,$12::text),0) ELSE 0 END AS available_slots
          FROM nearby p WHERE p.distance_km<=$6::double precision)
        SELECT * FROM matches WHERE NOT $11::boolean OR available_slots>0 ORDER BY distance_km,id LIMIT 100`
    },
    availability_schedule: {
        params: [day,1,"Asia/Kolkata"],
        sql: `WITH listing AS (
          SELECT p.id,p.capacity,p.is_available FROM parking_spaces p JOIN users u ON u.id=p.owner_id
          WHERE p.id=$2::integer AND p.archived_at IS NULL AND p.approval_status='APPROVED' AND p.admin_deactivated_at IS NULL AND u.account_status='ACTIVE'),
          slots AS (
          SELECT s.date,s.start_time,s.end_time,s.status FROM availability_slots s JOIN listing p ON p.id=s.parking_space_id AND p.is_available
          WHERE s.date BETWEEN GREATEST(COALESCE($1::date,CURRENT_DATE),CURRENT_DATE) AND GREATEST(COALESCE($1::date,CURRENT_DATE),CURRENT_DATE)+13),
        reservations AS (
          SELECT b.date,b.start_time,b.end_time FROM bookings b WHERE b.parking_space_id=$2::integer
            AND b.status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE','CANCELLATION_PENDING') AND b.date IN (SELECT date FROM slots)),
        boundaries AS (SELECT date,start_time AS point FROM slots UNION SELECT date,end_time FROM slots UNION SELECT date,start_time FROM reservations UNION SELECT date,end_time FROM reservations),
        segments AS (SELECT date,point AS start_time,LEAD(point) OVER(PARTITION BY date ORDER BY point) AS end_time FROM boundaries)
        SELECT i.date,i.start_time,i.end_time,p.capacity-parking_effective_load(p.id,i.date,i.start_time,i.end_time,$3::text) AS available_slots
        FROM segments i CROSS JOIN listing p WHERE i.end_time IS NOT NULL
          AND EXISTS(SELECT 1 FROM slots s WHERE s.date=i.date AND s.status='open' AND s.start_time<=i.start_time AND s.end_time>=i.end_time)
          AND NOT EXISTS(SELECT 1 FROM slots s WHERE s.date=i.date AND s.status='blocked' AND s.start_time<i.end_time AND s.end_time>i.start_time)`
    },
    overlapping_booking_check: {
        params: [1,day,"10:00","11:00"],
        sql: `SELECT b.id,b.start_time,b.end_time FROM bookings b WHERE b.parking_space_id=$1 AND b.date=$2
          AND b.status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE','CANCELLATION_PENDING')
          AND b.start_time<$4 AND b.end_time>$3`
    },
    seeker_booking_history: {
        params: [1],
        sql: `SELECT b.id,b.parking_space_id,b.date,b.start_time,b.end_time,b.amount,b.status,b.created_at,
          COALESCE(p.status,'UNPAID') AS payment_status,COALESCE(NULLIF(p.refund_status,'NOT_REQUESTED'),
          (SELECT r.status FROM refund_requests r WHERE r.booking_id=b.id ORDER BY r.id DESC LIMIT 1),p.refund_status) AS refund_status
          FROM bookings b JOIN parking_spaces ps ON ps.id=b.parking_space_id LEFT JOIN vehicles v ON v.id=b.vehicle_id
          LEFT JOIN LATERAL(SELECT status,refund_status FROM payments WHERE booking_id=b.id
            ORDER BY CASE WHEN status IN ('SUCCESS','REFUNDED') THEN 0 ELSE 1 END,id DESC LIMIT 1) p ON true
          WHERE b.seeker_id=$1 ORDER BY b.created_at DESC`
    },
    owner_bookings: {
        params: [1],
        sql: `SELECT b.id,b.seeker_id,b.parking_space_id,b.date,b.start_time,b.end_time,b.amount,b.status,b.created_at,
          COALESCE(p.status,'UNPAID') AS payment_status,p.refund_status,u.name AS seeker_name
          FROM bookings b JOIN parking_spaces ps ON ps.id=b.parking_space_id JOIN users u ON u.id=b.seeker_id
          LEFT JOIN vehicles v ON v.id=b.vehicle_id LEFT JOIN LATERAL(SELECT status,refund_status FROM payments WHERE booking_id=b.id
            ORDER BY CASE WHEN status IN ('SUCCESS','REFUNDED') THEN 0 ELSE 1 END,id DESC LIMIT 1) p ON true
          WHERE ps.owner_id=$1 ORDER BY b.created_at DESC`
    },
    payment_lookup: {
        params: [1],
        sql: `SELECT id,amount,status,refund_status,razorpay_order_id,razorpay_payment_id,created_at
          FROM payments WHERE booking_id=$1 ORDER BY id DESC`
    },
};

(async()=>{
    const pool=await connectBenchmark();
    try {
        if (!(await pool.query("SELECT EXISTS(SELECT 1 FROM benchmark_seed_runs) AS ok")).rows[0].ok) throw new Error("Benchmark seed missing; run seed.cjs first.");
        const fixtures=(await pool.query(`SELECT (SELECT id FROM parking_spaces WHERE approval_status='APPROVED' ORDER BY id LIMIT 1) AS space,
          (SELECT id FROM users WHERE role='seeker' AND email LIKE 'bench-%@benchmark.parkshare.invalid' ORDER BY id LIMIT 1) AS seeker,
          (SELECT id FROM users WHERE role='owner' AND email LIKE 'bench-%@benchmark.parkshare.invalid' ORDER BY id LIMIT 1) AS owner`)).rows[0];
        const paramsByName={...Object.fromEntries(Object.entries(workloads).map(([key,w])=>[key,w.params]))};
        paramsByName.availability_schedule=[day,fixtures.space,"Asia/Kolkata"];
        paramsByName.nearby_search=[day,"10:00","11:00",12.9716,77.5946,5,0,999999.99,null,null,false,"Asia/Kolkata"];
        paramsByName.seeker_booking_history=[fixtures.seeker];
        paramsByName.owner_bookings=[fixtures.owner];
        paramsByName.payment_lookup=[(await pool.query("SELECT id FROM payments ORDER BY id LIMIT 1")).rows[0]?.id||1];
        const plans={};
        for(const [name,work] of Object.entries(workloads)){
            try {
                const result=await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${work.sql}`,paramsByName[name]);
                plans[name]=result.rows[0]["QUERY PLAN"][0];
            } catch (error) {
                throw new Error(`Workload ${name} failed (${error.code || error.name}): ${error.message}`);
            }
        }
        const {rows:[server]}=await pool.query("SELECT version() AS version, current_setting('shared_buffers') AS shared_buffers, (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database())::int AS active_connections");
        const {rows:[counts]}=await pool.query("SELECT (SELECT count(*)::int FROM parking_spaces) AS spaces,(SELECT count(*)::int FROM bookings) AS bookings,(SELECT count(*)::int FROM payments) AS payments");
        const output={status:"PASSED",generatedAt:new Date().toISOString(),database:server,dataset:counts,plans,
          methodology:"Read-only endpoint-shaped SELECT statements; EXPLAIN ANALYZE executes each query locally against the isolated benchmark DB. No planner settings changed."};
        const file=reportPath("explain-workloads");writeJson(file,output);console.log(`EXPLAIN PASSED: ${Object.keys(plans).length} workloads; raw plans saved to ${file}`);
    } finally { await pool.end(); }
})().catch(error=>{console.error(`EXPLAIN blocked or failed: ${error.message || error.code || error.name}.`);process.exitCode=1;});
