const { randomUUID, createHmac }=require("node:crypto");
const { performance }=require("node:perf_hooks");
const { connectBenchmark,localApiBase,reportPath,writeJson }=require("./common.cjs");
const sizes=[10,50,100];

function signedBody(body,secret){const raw=JSON.stringify(body);return {raw,signature:createHmac("sha256",secret).update(raw).digest("hex")};}
async function makeFixture(pool,nonce,refund=false){
    const {rows:[fixture]}=await pool.query(`SELECT u.id AS seeker,u.refresh_token,v.id AS vehicle,p.id AS space,p.owner_id AS owner
      FROM users u JOIN vehicles v ON v.user_id=u.id CROSS JOIN LATERAL(SELECT id,owner_id FROM parking_spaces WHERE approval_status='APPROVED' ORDER BY id LIMIT 1) p
      WHERE u.role='seeker' AND u.email LIKE 'bench-%@benchmark.parkshare.invalid' ORDER BY u.id LIMIT 1`);
    const status=refund?"CANCELLATION_PENDING":"PENDING_PAYMENT";
    const {rows:[booking]}=await pool.query(`INSERT INTO bookings(seeker_id,parking_space_id,vehicle_id,date,start_time,end_time,amount,status,expires_at)
      VALUES($1,$2,$3,CURRENT_DATE+5,'10:00','11:00',100,$4,now()+interval '1 hour') RETURNING id`,[fixture.seeker,fixture.space,fixture.vehicle,status]);
    const payId=`pay_bench_${nonce}`;const orderId=`order_bench_${nonce}`;
    await pool.query(`INSERT INTO payments(booking_id,amount,status,payment_method,razorpay_order_id,razorpay_payment_id,refund_status,refund_amount)
      VALUES($1,100,$2,'RAZORPAY',$3,$4,$5,$6)`,[booking.id,refund?"SUCCESS":"PENDING",orderId,refund?payId:null,refund?"PENDING":"NOT_REQUESTED",refund?100:null]);
    const {rows:[payment]}=await pool.query("SELECT id FROM payments WHERE booking_id=$1",[booking.id]);
    return {...fixture,bookingId:booking.id,paymentId:payId,orderId,paymentDbId:payment.id,eventPrefix:`bench-${nonce}-`};
}

async function cleanup(pool,f){
    await pool.query("DELETE FROM notifications WHERE booking_id=$1",[f.bookingId]);
    await pool.query("DELETE FROM notifications WHERE user_id=$1 AND type='REFUND_PROCESSED' AND message=$2",
      [f.seeker,`Razorpay processed your refund for booking #${f.bookingId}.`]);
    await pool.query("DELETE FROM razorpay_payment_attempts WHERE payment_id=$1",[f.paymentDbId]);
    await pool.query("DELETE FROM razorpay_webhook_events WHERE event_id LIKE $1||'%'",[f.eventPrefix]);
    await pool.query("DELETE FROM payments WHERE id=$1",[f.paymentDbId]);
    await pool.query("DELETE FROM bookings WHERE id=$1",[f.bookingId]);
}

async function cleanupOrphanBenchmarkRefundNotifications(pool){
    const result=await pool.query(`DELETE FROM notifications n
      WHERE n.type='REFUND_PROCESSED'
        AND n.user_id IN (SELECT id FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid')
        AND n.message LIKE 'Razorpay processed your refund for booking #%'
        AND NOT EXISTS (SELECT 1 FROM bookings b
          WHERE n.message='Razorpay processed your refund for booking #'||b.id::text||'.')`);
    return result.rowCount;
}

async function send(base,secret,eventId,body){
    const {raw,signature}=signedBody(body,secret);
    const begin=performance.now();
    try{
        const response=await fetch(`${base}/api/payments/webhook`,{method:"POST",headers:{"Content-Type":"application/json","x-razorpay-signature":signature,"x-razorpay-event-id":eventId},body:raw,signal:AbortSignal.timeout(15000)});
        return {status:response.status,ms:performance.now()-begin};
    }catch(error){return {status:error.name==="TimeoutError"?"TIMEOUT":"NETWORK_ERROR",ms:performance.now()-begin};}
}

async function runCase(pool,base,secret,size,mode,refund=false){
    const nonce=randomUUID().replaceAll("-","").slice(0,14);
    const fixture=await makeFixture(pool,nonce,refund);
    try{
        const event=refund?"refund.processed":"payment.captured";
        const entity=refund?{id:`rfnd_bench_${nonce}`,payment_id:fixture.paymentId,amount:10000,status:"processed"}:
          {id:fixture.paymentId,order_id:fixture.orderId,amount:10000,currency:"INR",status:"captured"};
        const body=refund?{event,payload:{refund:{entity}}}:{event,payload:{payment:{entity}}};
        const ids=mode==="same-event-id"?Array(size).fill(`${fixture.eventPrefix}same`):Array.from({length:size},(_,i)=>`${fixture.eventPrefix}${i}`);
        const started=performance.now();
        const responses=await Promise.all(ids.map(id=>send(base,secret,id,body)));
        const elapsed=performance.now()-started;
        const {rows:[state]}=await pool.query(`SELECT p.status AS payment_status,p.refund_status,b.status AS booking_status,
          (SELECT count(*)::int FROM payments x WHERE x.booking_id=b.id) AS payment_rows,
          (SELECT count(*)::int FROM notifications WHERE booking_id=b.id) AS notifications,
          (SELECT count(*)::int FROM notifications n WHERE n.user_id=$3 AND n.type='REFUND_PROCESSED' AND n.message=$4) AS refund_notifications,
          (SELECT count(*)::int FROM razorpay_payment_attempts WHERE payment_id=p.id) AS attempts,
          (SELECT count(*)::int FROM razorpay_webhook_events WHERE event_id LIKE $2||'%') AS event_rows
          FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.id=$1`,[fixture.paymentDbId,fixture.eventPrefix,
            fixture.seeker,`Razorpay processed your refund for booking #${fixture.bookingId}.`]);
        const expectedEvents=mode==="same-event-id"?1:size;
        const expectedStatus=refund?"REFUNDED":"SUCCESS";
        const expectedBooking=refund?"CANCELLED":"CONFIRMED";
        const expectedNotifications=refund?1:3;
        const notificationRows=refund?state.refund_notifications:state.notifications;
        const pass=responses.every(r=>r.status===200)&&state.payment_rows===1&&state.payment_status===expectedStatus&&state.booking_status===expectedBooking&&
          notificationRows===expectedNotifications&&state.event_rows===expectedEvents&&(!refund||state.refund_status==="PROCESSED")&&
          (refund||state.attempts===1);
        const latency=responses.map(r=>r.ms).sort((a,b)=>a-b);
        return {status:pass?"PASSED":"FAILED",kind:refund?"refund.processed":"payment.captured",deliveryMode:mode,eventDeliveries:size,
          http200:responses.filter(r=>r.status===200).length,otherStatuses:responses.filter(r=>r.status!==200).map(r=>r.status),
          paymentRecordRows:state.payment_rows,finalPaymentStatus:state.payment_status,finalRefundStatus:state.refund_status,finalBookingStatus:state.booking_status,
          notificationRows,paymentAttemptRows:state.attempts,uniqueWebhookEventRows:state.event_rows,
          elapsedMs:Number(elapsed.toFixed(2)),p95DeliveryLatencyMs:Number(latency[Math.ceil(latency.length*.95)-1].toFixed(2))};
    }finally{await cleanup(pool,fixture);}
}

(async()=>{
    const base=localApiBase();
    const secret=process.env.RAZORPAY_WEBHOOK_SECRET;
    const keyId=process.env.RAZORPAY_KEY_ID;
    const keySecret=process.env.RAZORPAY_KEY_SECRET;
    if(!secret||!keyId?.startsWith("rzp_test_")||!keySecret){console.error("Payment reliability blocked: benchmark-only RAZORPAY test-mode placeholders are missing.");process.exit(2);}
    const pool=await connectBenchmark();
    const cases=[];
    let orphanRefundNotificationsCleaned=0;
    try{
        const ready=await fetch(`${base}/ready`,{signal:AbortSignal.timeout(5000)});if(ready.status!==200)throw new Error(`API readiness returned ${ready.status}.`);
        orphanRefundNotificationsCleaned=await cleanupOrphanBenchmarkRefundNotifications(pool);
        for(const size of sizes){
            for(const mode of ["same-event-id","distinct-event-ids"]){
                const result=await runCase(pool,base,secret,size,mode,false);cases.push(result);
                console.log(`${result.status} payment webhook ${size} ${mode}: HTTP 200 ${result.http200}/${size}; payment=${result.finalPaymentStatus}; notifications=${result.notificationRows}`);
                if(result.status!=="PASSED")break;
            }
            if(cases.at(-1)?.status!=="PASSED")break;
        }
        if(cases.every(x=>x.status==="PASSED"))for(const size of sizes){
            const result=await runCase(pool,base,secret,size,"same-event-id",true);cases.push(result);
            console.log(`${result.status} refund webhook ${size} repeated delivery: HTTP 200 ${result.http200}/${size}; refund=${result.finalRefundStatus}; notifications=${result.notificationRows}`);
            if(result.status!=="PASSED")break;
        }
        const invalidEventId=`bench-invalid-${randomUUID()}`;
        const invalid=await send(base,"wrong-benchmark-signature-secret",invalidEventId,{event:"payment.captured",payload:{payment:{entity:{id:"pay_bench_invalid"}}}});
        const invalidEventRows=(await pool.query("SELECT count(*)::int AS count FROM razorpay_webhook_events WHERE event_id=$1",[invalidEventId])).rows[0].count;
        const invalidPassed=invalid.status===400&&invalidEventRows===0;
        cases.push({status:invalidPassed?"PASSED":"FAILED",kind:"invalid-signature",expectedHttp:400,actualHttp:invalid.status,insertedEventRows:invalidEventRows});
        const status=cases.every(c=>c.status==="PASSED")?"PASSED":"FAILED";
        const output={status,generatedAt:new Date().toISOString(),api:base,environment:"isolated local benchmark database; synthetic signed webhook payloads; test-mode placeholder credentials; no provider HTTP calls",
          orphanRefundNotificationsCleaned,
          cases,limitations:["Does not test provider order creation or payment verification because those paths call the external API","Email/SMS delivery is not triggered by these webhook cases","Finite event counts do not prove all failure/retry schedules"]};
        const file=reportPath("payment-webhook-reliability");writeJson(file,output);console.log(`Payment webhook report: ${file}`);if(status!=="PASSED")process.exitCode=1;
    }finally{await pool.end();}
})().catch(error=>{console.error(`Payment reliability blocked or failed (${error.code||error.name}).`);process.exitCode=1;});
