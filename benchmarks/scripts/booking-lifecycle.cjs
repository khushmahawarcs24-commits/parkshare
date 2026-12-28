const {randomUUID}=require("node:crypto");
const {performance}=require("node:perf_hooks");
const {connectBenchmark,localApiBase,accessToken,reportPath,writeJson}=require("./common.cjs");
const roundsArg=process.argv.find(v=>v.startsWith("--rounds="));
const rounds=Number(roundsArg?.split("=")[1]||10);
if(!Number.isInteger(rounds)||rounds<1||rounds>10){console.error("--rounds must be an integer from 1 to 10.");process.exit(2);}

async function makeFixture(pool,tag,capacity=1){
    const prefix=`bench-lifecycle-${tag}-`;
    await pool.query(`INSERT INTO users(name,email,phone,password_hash,role,verification_status,account_status,refresh_token,bio)
      VALUES($1,$2,$3,'benchmark-only-not-a-login-hash','seeker','verified','ACTIVE',$4,'Temporary lifecycle fixture')`,
      [`Lifecycle ${tag}`,`${prefix}user@benchmark.parkshare.invalid`,`+1777${String(Math.floor(Math.random()*10000000)).padStart(7,"0")}`,`bench-lifecycle-token-${tag}`]);
    const {rows:[user]}=await pool.query("SELECT id,refresh_token FROM users WHERE email=$1",[`${prefix}user@benchmark.parkshare.invalid`]);
    const {rows:[vehicle]}=await pool.query("INSERT INTO vehicles(user_id,vehicle_number,vehicle_type) VALUES($1,$2,'car') RETURNING id",[user.id,`BL-${user.id}`]);
    const {rows:[owner]}=await pool.query("SELECT id FROM users WHERE role='owner' AND email LIKE 'bench-%@benchmark.parkshare.invalid' ORDER BY id LIMIT 1");
    const {rows:[space]}=await pool.query(`INSERT INTO parking_spaces(owner_id,title,description,address,latitude,longitude,price_per_hour,is_available,photos,approval_status,capacity,vehicle_types)
      VALUES($1,$2,'Temporary lifecycle listing','Benchmark-only location',12.9716,77.5946,100,true,ARRAY[]::text[],'APPROVED',$3,ARRAY['car']::text[]) RETURNING id`,[owner.id,`Lifecycle ${tag}`,capacity]);
    const {rows:[slot]}=await pool.query("INSERT INTO availability_slots(parking_space_id,date,start_time,end_time,status,source) VALUES($1,CURRENT_DATE+5,'10:00','13:00','open','manual') RETURNING date::text AS date",[space.id]);
    return {prefix,user,vehicleId:vehicle.id,spaceId:space.id,date:slot.date,token:accessToken(user.id,user.refresh_token)};
}
async function booking(pool,f,overrides={}){
    const expiresAtSql=overrides.expired?"CURRENT_TIMESTAMP - INTERVAL '1 minute'":"CURRENT_TIMESTAMP + INTERVAL '1 hour'";
    const {rows:[row]}=await pool.query(`INSERT INTO bookings(seeker_id,parking_space_id,vehicle_id,date,start_time,end_time,amount,status,expires_at)
      VALUES($1,$2,$3,$4,'10:00','11:00',100,'PENDING_PAYMENT',${expiresAtSql}) RETURNING id`,
      [f.user.id,f.spaceId,f.vehicleId,f.date]);
    return row.id;
}
async function call(base,path,method,token,body){
    const t=performance.now();
    try{const res=await fetch(`${base}${path}`,{method,headers:{Authorization:`Bearer ${token}`,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});return {status:res.status,ms:performance.now()-t};}
    catch(error){return {status:error.name==="TimeoutError"?"TIMEOUT":"NETWORK_ERROR",ms:performance.now()-t};}
}
async function cleanup(pool,f){
    await pool.query("DELETE FROM notifications WHERE booking_id IN(SELECT id FROM bookings WHERE parking_space_id=$1)",[f.spaceId]);
    await pool.query("DELETE FROM payments WHERE booking_id IN(SELECT id FROM bookings WHERE parking_space_id=$1)",[f.spaceId]);
    await pool.query("DELETE FROM bookings WHERE parking_space_id=$1",[f.spaceId]);
    await pool.query("DELETE FROM availability_slots WHERE parking_space_id=$1",[f.spaceId]);
    await pool.query("DELETE FROM parking_spaces WHERE id=$1",[f.spaceId]);
    await pool.query("DELETE FROM vehicles WHERE user_id=$1",[f.user.id]);
    await pool.query("DELETE FROM users WHERE id=$1",[f.user.id]);
}

(async()=>{
    const base=localApiBase();const pool=await connectBenchmark();const results=[];let failed=false;
    try{
        if(!(await pool.query("SELECT EXISTS(SELECT 1 FROM benchmark_seed_runs) AS ok")).rows[0].ok)throw new Error("Benchmark seed missing.");
        const ready=await fetch(`${base}/ready`,{signal:AbortSignal.timeout(5000)});if(ready.status!==200)throw new Error(`API readiness returned ${ready.status}.`);
        for(let round=1;round<=rounds&&!failed;round++){
            for(const kind of ["parallel-cancel-retry","expired-pending-cancel","create-cancel-race"]){
                const tag=`${round}-${kind}-${randomUUID().replaceAll("-","").slice(0,10)}`;const f=await makeFixture(pool,tag);let originalId;
                try{
                    if(kind==="expired-pending-cancel"){
                        originalId=await booking(pool,f,{expired:true});
                        const {rows:[before]}=await pool.query(`SELECT status,expires_at::text AS expires_at,
                          expires_at <= clock_timestamp() AS expired FROM bookings WHERE id=$1`,[originalId]);
                        const response=await call(base,`/api/bookings/${originalId}/cancel`,"PATCH",f.token,{});
                        const {rows:[state]}=await pool.query("SELECT status FROM bookings WHERE id=$1",[originalId]);
                        const pass=before.expired&&response.status===409&&state.status==="PENDING_PAYMENT";
                        results.push({round,kind,status:pass?"PASSED":"FAILED",fixtureExpired:before.expired,
                          expiresAtDatabaseLocal:before.expires_at,httpStatus:response.status,bookingStatus:state.status});
                    }else if(kind==="parallel-cancel-retry"){
                        originalId=await booking(pool,f);
                        const responses=await Promise.all(Array.from({length:10},()=>call(base,`/api/bookings/${originalId}/cancel`,"PATCH",f.token,{})));
                        const {rows:[state]}=await pool.query("SELECT b.status,(SELECT count(*)::int FROM notifications n WHERE n.booking_id=b.id) AS notifications FROM bookings b WHERE b.id=$1",[originalId]);
                        const pass=responses.every(x=>x.status===200)&&state.status==="CANCELLED"&&state.notifications===2;
                        results.push({round,kind,status:pass?"PASSED":"FAILED",deliveries:10,http200:responses.filter(x=>x.status===200).length,
                          bookingStatus:state.status,notificationRows:state.notifications,p95Ms:Number([...responses].map(x=>x.ms).sort((a,b)=>a-b)[8].toFixed(2))});
                    }else{
                        originalId=await booking(pool,f);
                        const requestKey=randomUUID();
                        const [cancel,create]=await Promise.all([
                            call(base,`/api/bookings/${originalId}/cancel`,"PATCH",f.token,{}),
                            call(base,"/api/bookings/create","POST",f.token,{parkingId:f.spaceId,vehicleId:f.vehicleId,date:f.date,startTime:"10:00",endTime:"11:00",requestKey})
                        ]);
                        const {rows:[state]}=await pool.query(`SELECT b.status AS old_status,
                          (SELECT count(*)::int FROM bookings x WHERE x.parking_space_id=$2 AND x.status IN('PENDING_PAYMENT','CONFIRMED','ACTIVE','CANCELLATION_PENDING')
                           AND (x.status<>'PENDING_PAYMENT' OR x.expires_at IS NULL OR x.expires_at>clock_timestamp())) AS live_rows,
                          parking_peak_load($2,$3,'10:00','11:00') AS peak_load FROM bookings b WHERE b.id=$1`,[originalId,f.spaceId,f.date]);
                        const pass=cancel.status===200&&[201,409].includes(create.status)&&state.old_status==="CANCELLED"&&state.live_rows<=1&&state.peak_load<=1;
                        results.push({round,kind,status:pass?"PASSED":"FAILED",cancelHttp:cancel.status,createHttp:create.status,
                          oldBookingStatus:state.old_status,finalLiveBookingRows:state.live_rows,finalPeakLoad:state.peak_load});
                    }
                    if(results.at(-1).status!=="PASSED")failed=true;
                }finally{await cleanup(pool,f);}
            }
        }
        const output={status:failed?"FAILED":"PASSED",generatedAt:new Date().toISOString(),roundsRequested:rounds,results,
          providerCalls:0,notificationDelivery:"Database rows only; no external email/SMS delivery",limitations:["Pending-payment cancellation is tested without a captured payment; provider refund submission is not called","Race outcome may validly be HTTP 409 or HTTP 201, but database occupancy must stay within capacity","Finite local repeats do not prove all race schedules"]};
        const file=reportPath("booking-lifecycle");writeJson(file,output);console.log(`Booking lifecycle ${output.status}; report: ${file}`);if(failed)process.exitCode=1;
    }finally{await pool.end();}
})().catch(error=>{console.error(`Booking lifecycle blocked or failed (${error.code||error.name}).`);process.exitCode=1;});
