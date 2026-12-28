const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { performance } = require("node:perf_hooks");
const { connectBenchmark, localApiBase, accessToken, reportPath, writeJson, fail, root } = require("./common.cjs");
const execFileAsync=promisify(execFile);
const backendRequire = require("node:module").createRequire(path.join(root, "backend", "package.json"));
const redis = backendRequire("redis");

const arg = name => process.argv.find(v => v.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = name => process.argv.includes(`--${name}`);
const routeName = arg("route") || "search";
const levels = (arg("concurrency") || "1,10,25,50,100,200").split(",").map(Number);
const durationMs = Number(arg("duration") || 30000);
const warmupMs = Number(arg("warmup") || 5000);
const runs = Number(arg("runs") || 3);
if (!Number.isFinite(durationMs) || durationMs < 1000 || !Number.isFinite(warmupMs) || warmupMs < 0 || !Number.isInteger(runs) || runs < 1 || runs > 5) fail("Invalid duration, warmup, or runs argument.");
const maxConcurrency = has("--allow-500") ? 500 : 200;
if (levels.some(n => !Number.isInteger(n) || n < 1 || n > maxConcurrency) || levels.includes(500) && !has("--allow-500")) fail("Concurrency must be 1–200. Concurrency 500 requires --allow-500 and a deliberate environment review.");

function percentile(values, p) {
    if (!values.length) return null;
    const sorted = [...values].sort((a,b)=>a-b);
    return Number(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)].toFixed(2));
}
function datePlus(days = 2) { const d = new Date(); d.setUTCDate(d.getUTCDate()+days); return d.toISOString().slice(0,10); }
function stats(samples, success, total, duration, cpuDelta, rss) {
    const ok = samples.filter(x=>x.ok).map(x=>x.ms);
    const errors = samples.filter(x=>!x.ok);
    const byteSamples = samples.filter(x=>Number.isFinite(x.responseBytes)).map(x=>x.responseBytes);
    const cacheStatuses = samples.reduce((all,x)=>{const key=x.cacheStatus||"UNAVAILABLE";all[key]=(all[key]||0)+1;return all;},{});
    return {
        requests: total, successful: success, failed: total-success,
        successfulRps: Number((success/(duration/1000)).toFixed(2)), totalRps: Number((total/(duration/1000)).toFixed(2)),
        errorRatePct: Number((total ? 100*(total-success)/total : 0).toFixed(3)),
        latencyMs: { average: ok.length ? Number((ok.reduce((a,b)=>a+b,0)/ok.length).toFixed(2)) : null,
            p50: percentile(ok,.50), p90: percentile(ok,.90), p95: percentile(ok,.95), p99: percentile(ok,.99), max: ok.length ? Number(ok.reduce((a,b)=>Math.max(a,b),0).toFixed(2)) : null },
        timeoutCount: errors.filter(x=>x.timeout).length,
        errorStatuses: errors.reduce((all,x)=>{const k=String(x.status||x.error||"unknown");all[k]=(all[k]||0)+1;return all;},{}),
        responseBodyBytes: { average: byteSamples.length ? Number((byteSamples.reduce((a,b)=>a+b,0)/byteSamples.length).toFixed(1)) : null,
            p50: percentile(byteSamples,.50), p95: percentile(byteSamples,.95), max: byteSamples.length ? Math.max(...byteSamples) : null },
        cacheStatuses,
        loadGenerator: { cpuMs: cpuDelta, rssPeakMiB: Number((rss/1024/1024).toFixed(1)) },
    };
}

function parseRedisInfo(raw) {
    const values = {};
    for (const line of raw.split(/\r?\n/)) {
        if (!line || line.startsWith("#")) continue;
        const split = line.indexOf(":");
        if (split > 0) values[line.slice(0, split)] = line.slice(split + 1);
    }
    return values;
}

async function redisSnapshot(client) {
    const [memoryRaw, statsRaw, dbSize] = await Promise.all([client.info("memory"), client.info("stats"), client.dbSize()]);
    const memory = parseRedisInfo(memoryRaw);
    const counters = parseRedisInfo(statsRaw);
    const scanKeys = async pattern => {
        const keys = [];
        let count = 0;
        let cursor = "0";
        do {
            const page = await client.scan(cursor, { MATCH: pattern, COUNT: 500 });
            cursor = String(page.cursor);
            for (const key of page.keys) {
                if (key.endsWith(":version")) continue;
                count++;
                if (keys.length < 50) keys.push(key);
            }
        } while (cursor !== "0");
        return { count, keys };
    };
    const [cacheKeys, admissionKeys] = await Promise.all([
        scanKeys("parkshare:cache:parking-search:*"),
        scanKeys("parkshare:cache:parking-search-admission:*")
    ]);
    const sampleKeys = async keys => {
        const measured = await Promise.all(keys.map(async key => ({
            bytes: await client.memoryUsage(key),
            ttlSeconds: await client.ttl(key),
        })));
        const memoryValues = measured.filter(x=>Number.isFinite(x.bytes)).map(x=>x.bytes);
        const ttlValues = measured.filter(x=>x.ttlSeconds >= 0).map(x=>x.ttlSeconds);
        return {
            sampledEntryCount: memoryValues.length,
            sampledEntryMemoryBytes: { average: memoryValues.length ? Number((memoryValues.reduce((a,b)=>a+b,0)/memoryValues.length).toFixed(1)) : null,
                max: memoryValues.length ? Math.max(...memoryValues) : null },
            sampledEntryTtlSeconds: { average: ttlValues.length ? Number((ttlValues.reduce((a,b)=>a+b,0)/ttlValues.length).toFixed(2)) : null,
                min: ttlValues.length ? Math.min(...ttlValues) : null, max: ttlValues.length ? Math.max(...ttlValues) : null },
        };
    };
    const [cacheSample, admissionSample] = await Promise.all([
        sampleKeys(cacheKeys.keys), sampleKeys(admissionKeys.keys)
    ]);
    return {
        databaseKeyCount: dbSize,
        searchCacheKeyCount: cacheKeys.count,
        searchCacheEntries: cacheSample,
        searchCacheAdmissionKeyCount: admissionKeys.count,
        searchCacheAdmissionEntries: admissionSample,
        usedMemoryBytes: Number(memory.used_memory || 0), peakMemoryBytes: Number(memory.used_memory_peak || 0),
        maxMemoryBytes: Number(memory.maxmemory || 0), evictedKeys: Number(counters.evicted_keys || 0), expiredKeys: Number(counters.expired_keys || 0),
        keyspaceHits: Number(counters.keyspace_hits || 0), keyspaceMisses: Number(counters.keyspace_misses || 0),
    };
}

async function connectRedisDiagnostics() {
    const value = process.env.PS_BENCH_REDIS_URL || "redis://127.0.0.1:56379";
    let url;
    try { url = new URL(value); } catch { fail("Benchmark Redis diagnostics URL is invalid."); }
    if (url.protocol !== "redis:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname.toLowerCase()) ||
        url.port !== "56379" || url.username || url.password || url.search || url.hash || url.pathname !== "") {
        fail("Redis diagnostics are restricted to the isolated benchmark Redis on loopback port 56379.");
    }
    const client = redis.createClient({ url: value });
    client.on("error", () => {});
    try { await client.connect(); return client; }
    catch (error) { await client.disconnect().catch(()=>{}); fail(`Cannot connect to isolated benchmark Redis for read-only diagnostics (${error.code || error.name}).`); }
}

async function main() {
    const base = localApiBase();
    const configPath = path.join(root,"benchmarks","scenarios","http.json");
    const scenarios = JSON.parse(fs.readFileSync(configPath,"utf8"));
    const scenario = scenarios[routeName];
    if (!scenario) fail(`Unknown HTTP route '${routeName}'. Available: ${Object.keys(scenarios).join(", ")}`);
    const pool = await connectBenchmark();
    let redisDiagnostics = null;
    try {
        if (routeName.startsWith("search")) redisDiagnostics = await connectRedisDiagnostics();
        const seeded = (await pool.query("SELECT EXISTS(SELECT 1 FROM benchmark_seed_runs) AS ok")).rows[0].ok;
        if (!seeded) fail("Database has no benchmark seed run. Run seed.cjs first.");
        const { rows: [space] } = await pool.query("SELECT id FROM parking_spaces WHERE approval_status='APPROVED' AND archived_at IS NULL ORDER BY id LIMIT 1");
        const role=scenario.auth==="owner"?"owner":"seeker";
        const { rows: users } = scenario.auth ? await pool.query("SELECT id,refresh_token FROM users WHERE email LIKE 'bench-%@benchmark.parkshare.invalid' AND role=$1 ORDER BY id",[role]) : {rows:[]};
        if (!space || scenario.auth && !users.length) fail("Seeded HTTP fixtures are incomplete.");
        const tokens=users.map(user=>accessToken(user.id,user.refresh_token));
        const date = datePlus();
        const route = scenario.path.replaceAll("{spaceId}",String(space.id)).replaceAll("{date}",date);
        const url = new URL(route,base);
        let requestSequence=0;let authSequence=0;let coordinateSeed=0;
        const check = async () => {
            const requestUrl=new URL(url);
            if(routeName==="search-cold"){
                const seq=requestSequence++;
                const seed=coordinateSeed;
                requestUrl.searchParams.set("latitude",String(12.96+seed*0.000001+(seq%2000)*0.00001));
                requestUrl.searchParams.set("longitude",String(77.58+seed*0.000001+(Math.floor(seq/2000)%2000)*0.00001));
            }
            const headers=scenario.auth?{Authorization:`Bearer ${tokens[authSequence++%tokens.length]}`}:{ };
            const response = await fetch(requestUrl,{headers,signal:AbortSignal.timeout(15000)});
            let body; let responseBytes=null;
            try { const text=await response.text(); responseBytes=Buffer.byteLength(text); body=JSON.parse(text); } catch { body=null; }
            const valid = response.status===200 && body!==null && typeof body==="object";
            const cacheStatus=response.headers.get("x-cache")||null;
            if (valid && scenario.bodyKey && !Object.hasOwn(body,scenario.bodyKey)) return { ok:false,status:response.status,error:"response-shape",cacheStatus,responseBytes };
            return { ok:valid,status:response.status,error:valid?null:"http-or-json",cacheStatus,responseBytes };
        };
        const first = await check();
        if (!first.ok) fail(`Preflight for ${routeName} returned ${first.status || first.error}.`);
        const results=[];let sweepFailed=false;let sweepStopped=false;let stoppedReason=null;
        for (const concurrency of levels) {
            if(sweepFailed||sweepStopped)break;
            for (let run=1;run<=runs;run++) {
                const warmupEnd=Date.now()+warmupMs;
                requestSequence=0;coordinateSeed=concurrency*3+run+1000;
                let warmupErrors=0;
                const warmWorkers=Array.from({length:concurrency},async()=>{while(Date.now()<warmupEnd){try{const r=await check();if(!r.ok)warmupErrors++;}catch{warmupErrors++;}}});
                await Promise.all(warmWorkers);
                if (warmupErrors) fail(`Warmup observed ${warmupErrors} failed requests at concurrency ${concurrency}.`);

                const redisBefore=redisDiagnostics?await redisSnapshot(redisDiagnostics):null;

                const samples=[]; let success=0,total=0;
                requestSequence=0;coordinateSeed=concurrency*3+run;
                const connectionSamples=[];let monitorBusy=false;
                const monitor=setInterval(async()=>{
                    if(monitorBusy)return;monitorBusy=true;
                    try{const {rows:[counts]}=await pool.query(`SELECT count(*) FILTER(WHERE application_name='parkshare-benchmark-tool')::int AS tool,
                      count(*) FILTER(WHERE application_name<>'parkshare-benchmark-tool')::int AS other
                      FROM pg_stat_activity WHERE datname=current_database()`);connectionSamples.push(counts);}catch{}finally{monitorBusy=false;}
                },1000);
                const containerSamples=[];let dockerStatsBusy=false;
                const sampleDocker=async()=>{
                    if(dockerStatsBusy)return;dockerStatsBusy=true;
                    try{
                        const {stdout}=await execFileAsync("docker",["stats","--no-stream","--format","{{json .}}",
                          "parkshare-benchmark-benchmark-api-1","parkshare-benchmark-benchmark-postgres-1","parkshare-benchmark-benchmark-redis-1"],{timeout:7000,maxBuffer:1024*1024});
                        const parsed=stdout.trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
                        containerSamples.push(parsed.map(row=>({name:row.Name,cpu:row.CPUPerc,memory:row.MemUsage,memoryPercent:row.MemPerc})));
                    }catch{}finally{dockerStatsBusy=false;}
                };
                void sampleDocker();
                const dockerMonitor=setInterval(sampleDocker,2500);
                let rssPeak=process.memoryUsage().rss;
                const rssMonitor=setInterval(()=>{rssPeak=Math.max(rssPeak,process.memoryUsage().rss);},500);
                const stopAt=Date.now()+durationMs;
                const startCpu=process.resourceUsage();
                const worker=async()=>{
                    while(Date.now()<stopAt){
                        const started=performance.now(); let sample;
                        try { sample=await check(); }
                        catch(error){sample={ok:false,error:error.name,timeout:error.name==="TimeoutError"||error.name==="AbortError"};}
                        const ms=performance.now()-started; total++;
                        if(sample.ok)success++;
                        samples.push({ok:sample.ok,ms,status:sample.status,error:sample.error,timeout:sample.timeout||false,
                          cacheStatus:sample.cacheStatus,responseBytes:sample.responseBytes});
                    }
                };
                await Promise.all(Array.from({length:concurrency},worker));
                const redisAfter=redisDiagnostics?await redisSnapshot(redisDiagnostics):null;
                clearInterval(monitor);
                clearInterval(dockerMonitor);clearInterval(rssMonitor);rssPeak=Math.max(rssPeak,process.memoryUsage().rss);
                if(monitorBusy)await new Promise(resolve=>setTimeout(resolve,50));
                const endCpu=process.resourceUsage();
                const cpuDelta=Number(((endCpu.userCPUTime+endCpu.systemCPUTime)-(startCpu.userCPUTime+startCpu.systemCPUTime))/1000).toFixed(2);
                const peakContainerMemoryPct=containerSamples.flat().reduce((max,row)=>Math.max(max,Number.parseFloat(row.memoryPercent)||0),0);
                const runResult={route:routeName,concurrency,run,durationMs,measuredWindowMs:durationMs,
                    result:{...stats(samples,success,total,durationMs,cpuDelta,process.memoryUsage().rss),
                      loadGenerator:{cpuMs:cpuDelta,rssPeakMiB:Number((rssPeak/1024/1024).toFixed(1))},
                      databaseConnections:{maxBenchmarkTool:connectionSamples.reduce((m,s)=>Math.max(m,s.tool),0),maxOther:connectionSamples.reduce((m,s)=>Math.max(m,s.other),0),samples:connectionSamples.length},
                      containers:{sampleCount:containerSamples.length,peakMemoryPercent:peakContainerMemoryPct,samples:containerSamples},
                      redisDiagnostics:redisBefore&&redisAfter?{before:redisBefore,after:redisAfter,
                        keyspaceHitDelta:redisAfter.keyspaceHits-redisBefore.keyspaceHits,
                        keyspaceMissDelta:redisAfter.keyspaceMisses-redisBefore.keyspaceMisses}:null},status:success===total?"PASSED":"FAILED"};
                results.push(runResult);
                console.log(`${routeName} c=${concurrency} run=${run}: ${runResult.result.successfulRps} successful req/s, p95=${runResult.result.latencyMs.p95}ms, p99=${runResult.result.latencyMs.p99}ms, ${total} requests`);
                if(success!==total){sweepFailed=true;console.error(`Stopping sweep after ${total-success} failed requests; partial results will be retained.`);break;}
                if(containerSamples.length&&peakContainerMemoryPct>=85){sweepStopped=true;stoppedReason=`Docker container memory reached ${peakContainerMemoryPct}% at concurrency ${concurrency}; higher levels were not attempted.`;console.error(`Safety stop: ${stoppedReason}`);break;}
            }
        }
        const artifact={ status:sweepFailed?"FAILED":sweepStopped?"BLOCKED":"PASSED",stoppedReason,generatedAt:new Date().toISOString(), base, route:routeName,
            concurrencyMeaning:"simultaneous in-flight worker loops; not unique users or a target requests/second rate",
            authFixtureUsers:tokens.length,cacheCondition:routeName==="search-cold"?"Cache-miss-oriented query distribution using deterministic unique coordinates per measured run":routeName==="search"?"Repeated identical URL; after warmup primarily measures the endpoint's Redis cache-hit path":"Repeated endpoint/request fixture; no Redis result cache is assumed for this route",
            durationMs,warmupMs,runs,results,limitations:["Loopback local synthetic dataset only","No payment provider/email/SMS calls","Cold search request keys are deterministic and finite; request counts are checked in artifacts"] };
        const file=reportPath(`http-${routeName}`);writeJson(file,artifact);console.log(`Raw runs saved: ${file}`);if(sweepFailed||sweepStopped)process.exitCode=1;
    } finally { if(redisDiagnostics?.isOpen)await redisDiagnostics.quit(); await pool.end(); }
}
main().catch(error=>{console.error(`HTTP benchmark failed or blocked (${error.code||error.name}): ${error.message || "no additional details"}`);process.exitCode=1;});
