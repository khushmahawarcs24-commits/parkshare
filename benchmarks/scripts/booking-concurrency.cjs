const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { connectBenchmark, localApiBase, accessToken, reportPath, writeJson } = require("./common.cjs");
const roundsArg=process.argv.find(v=>v.startsWith("--rounds="));
const rounds=Number(roundsArg?.split("=")[1]||10);
if(!Number.isInteger(rounds)||rounds<1||rounds>10){console.error("--rounds must be an integer from 1 to 10.");process.exit(2);}
const scenarios=[
    {name:"capacity-1-same-window",capacity:1,attempts:100,windows:[["10:00","11:00"]],expected:1},
    {name:"capacity-5-same-window",capacity:5,attempts:100,windows:[["10:00","11:00"]],expected:5},
    {name:"capacity-10-same-window",capacity:10,attempts:200,windows:[["10:00","11:00"]],expected:10},
    {name:"capacity-1-partial-overlap",capacity:1,attempts:100,windows:[["10:00","11:30"],["11:00","12:00"]],expected:1},
    {name:"capacity-1-adjacent",capacity:1,attempts:100,windows:[["10:00","11:00"],["11:00","12:00"]],expected:2},
];
const p95=a=>{if(!a.length)return null;const b=[...a].sort((x,y)=>x-y);return Number(b[Math.ceil(b.length*.95)-1].toFixed(2));};

async function createUsers(pool,prefix,count){
    await pool.query(`INSERT INTO users(name,email,phone,password_hash,role,verification_status,account_status,refresh_token,bio)
      SELECT 'Concurrency User '||g,$1||g||'@benchmark.parkshare.invalid','+1666'||lpad(g::text,7,'0'),
        'benchmark-only-not-a-login-hash','seeker','verified','ACTIVE',$2||g,'Temporary concurrency fixture'
      FROM generate_series(1,$3) AS g`,[prefix,`bench-concurrency-token-${prefix}`,count]);
    await pool.query(`INSERT INTO vehicles(user_id,vehicle_number,vehicle_type)
      SELECT id,'BC-'||id,'car' FROM users WHERE email LIKE $1||'%@benchmark.parkshare.invalid'`,[prefix]);
    return (await pool.query(`SELECT u.id,u.refresh_token,v.id AS vehicle_id FROM users u JOIN vehicles v ON v.user_id=u.id
      WHERE u.email LIKE $1||'%@benchmark.parkshare.invalid' ORDER BY u.id`,[prefix])).rows;
}

async function cleanup(pool,spaceId,prefix){
    if(spaceId){
        await pool.query("DELETE FROM notifications WHERE booking_id IN (SELECT id FROM bookings WHERE parking_space_id=$1)",[spaceId]);
        await pool.query("DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE parking_space_id=$1)",[spaceId]);
        await pool.query("DELETE FROM bookings WHERE parking_space_id=$1",[spaceId]);
        await pool.query("DELETE FROM availability_slots WHERE parking_space_id=$1",[spaceId]);
        await pool.query("DELETE FROM parking_spaces WHERE id=$1",[spaceId]);
    }
    await pool.query("DELETE FROM vehicles WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1||'%@benchmark.parkshare.invalid')",[prefix]);
    await pool.query("DELETE FROM users WHERE email LIKE $1||'%@benchmark.parkshare.invalid'",[prefix]);
}

(async()=>{
    const base=localApiBase();
    const pool=await connectBenchmark();
    const summary=[];
    let failed=false;
    try{
        if(!(await pool.query("SELECT EXISTS(SELECT 1 FROM benchmark_seed_runs) AS ok")).rows[0].ok)throw new Error("Benchmark seed missing.");
        const ready=await fetch(`${base}/ready`,{signal:AbortSignal.timeout(5000)});
        if(ready.status!==200)throw new Error(`API readiness returned ${ready.status}.`);
        const {rows:[owner]}=await pool.query("SELECT id FROM users WHERE role='owner' AND email LIKE 'bench-%@benchmark.parkshare.invalid' ORDER BY id LIMIT 1");
        if(!owner)throw new Error("Benchmark owner fixture missing.");
        const before=(await pool.query("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()")).rows[0].deadlocks;
        for(let round=1;round<=rounds&&!failed;round++){
            for(const spec of scenarios){
                const suffix=`r${round}-${spec.name}-${randomUUID().replaceAll("-","").slice(0,12)}`;
                const prefix=`bench-concurrency-${suffix}-`;
                let spaceId=null;
                try{
                    const users=await createUsers(pool,prefix,spec.attempts);
                    const {rows:[space]}=await pool.query(`INSERT INTO parking_spaces(owner_id,title,description,address,latitude,longitude,price_per_hour,is_available,photos,approval_status,capacity,vehicle_types)
                      VALUES($1,$2,'Temporary isolated race-test listing','Benchmark-only location',12.9716,77.5946,100,true,ARRAY[]::text[],'APPROVED',$3,ARRAY['car']::text[])
                      RETURNING id`,[owner.id,`Temporary ${suffix}`,spec.capacity]);
                    spaceId=space.id;
                    const {rows:[slot]}=await pool.query(`INSERT INTO availability_slots(parking_space_id,date,start_time,end_time,status,source)
                      VALUES($1,CURRENT_DATE+5,'10:00','13:00','open','manual') RETURNING date::text AS date`,[spaceId]);
                    const times=users.map((_,i)=>spec.windows.length===1?spec.windows[0]:spec.windows[i%spec.windows.length]);
                    const latencies=[];
                    const started=performance.now();
                    const outcomes=await Promise.all(users.map(async(user,i)=>{
                        const t0=performance.now();
                        try{
                            const response=await fetch(`${base}/api/bookings/create`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${accessToken(user.id,user.refresh_token)}`},
                              body:JSON.stringify({parkingId:spaceId,vehicleId:user.vehicle_id,date:slot.date,startTime:times[i][0],endTime:times[i][1],requestKey:randomUUID()}),signal:AbortSignal.timeout(30000)});
                            latencies.push(performance.now()-t0);
                            return response.status;
                        }catch(error){latencies.push(performance.now()-t0);return error.name==="TimeoutError"?"TIMEOUT":"NETWORK_ERROR";}
                    }));
                    const elapsedMs=performance.now()-started;
                    const accepted=outcomes.filter(s=>s===201).length;
                    const rejected=outcomes.filter(s=>s===409).length;
                    const unexpected=outcomes.filter(s=>s!==201&&s!==409);
                    const {rows:[state]}=await pool.query(`SELECT count(*)::int AS bookings,
                      parking_peak_load($1,CURRENT_DATE+5,'10:00','11:00')::int AS first_window_load,
                      parking_peak_load($1,CURRENT_DATE+5,'11:00','12:00')::int AS second_window_load
                      FROM bookings WHERE parking_space_id=$1`,[spaceId]);
                    const pass=accepted===spec.expected&&state.bookings===spec.expected&&!unexpected.length&&state.first_window_load<=spec.capacity&&state.second_window_load<=spec.capacity&&
                      rejected===spec.attempts-spec.expected;
                    const record={round,scenario:spec.name,capacity:spec.capacity,attempts:spec.attempts,accepted,rejected,unexpectedStatuses:unexpected,
                      finalBookingRows:state.bookings,observedPeakLoads:[state.first_window_load,state.second_window_load],expectedAccepted:spec.expected,
                      completionMs:Number(elapsedMs.toFixed(2)),latencyP95Ms:p95(latencies),status:pass?"PASSED":"FAILED"};
                    summary.push(record);
                    console.log(`${record.status} ${spec.name} round ${round}: ${accepted}/${spec.attempts} accepted; peak=${record.observedPeakLoads.join("/")}; p95=${record.latencyP95Ms}ms`);
                    if(!pass)failed=true;
                }finally{
                    if(spaceId||prefix) await cleanup(pool,spaceId,prefix);
                }
            }
        }
        const after=(await pool.query("SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()")).rows[0].deadlocks;
        const status=failed?"FAILED":"PASSED";
        const out={status,generatedAt:new Date().toISOString(),api:base,roundsRequested:rounds,roundsCompleted:Math.floor(summary.length/scenarios.length),
          scenarios:summary,databaseDeadlockDelta:Number(after)-Number(before),
          methodology:"Concurrent independent authenticated synthetic users; requests launched from one Promise.all batch; temporary benchmark-only listing, availability slot, users, vehicles, bookings, and notifications are removed after each case.",
          limitations:["A finite local run is not proof of universal race-free behavior","Simultaneous means client requests launched in the same event-loop batch, not a hardware synchronized start barrier","Cancellation, expired hold, and concurrent payment confirmation races are not covered by this script"]};
        const file=reportPath("booking-concurrency");writeJson(file,out);console.log(`Concurrency report: ${file}`);
        if(failed)process.exitCode=1;
    }finally{await pool.end();}
})().catch(error=>{console.error(`Concurrency test blocked or failed (${error.code||error.name}).`);process.exitCode=1;});
