const path = require("node:path");
const fs = require("node:fs");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "../..");
const backendRequire = createRequire(path.join(root, "backend", "package.json"));
const dotenv = backendRequire("dotenv");
const pg = backendRequire("pg");
const jwt = backendRequire("jsonwebtoken");
const envFile = path.join(root, "benchmarks", ".env.benchmark");
if (fs.existsSync(envFile)) dotenv.config({ path: envFile, quiet: true, override: true });
const backendEnvFile = path.join(root, "backend", ".env.benchmark");
if (fs.existsSync(backendEnvFile)) dotenv.config({ path: backendEnvFile, quiet: true, override: true });
process.env.RAZORPAY_KEY_ID = process.env.PS_BENCH_RAZORPAY_KEY_ID || "rzp_test_benchmark_disabled";
process.env.RAZORPAY_KEY_SECRET = process.env.PS_BENCH_RAZORPAY_KEY_SECRET || "benchmark-only-no-network";
process.env.RAZORPAY_WEBHOOK_SECRET = process.env.PS_BENCH_WEBHOOK_SECRET || "local-only-benchmark-webhook-secret";

function fail(message) {
    console.error(`BENCHMARK BLOCKED: ${message}`);
    process.exitCode = 2;
    throw new Error(message);
}

function loopbackHost(host) {
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(String(host || "").toLowerCase());
}

function databaseConfig() {
    const config = {
        host: process.env.PS_BENCH_DB_HOST || "127.0.0.1",
        port: Number(process.env.PS_BENCH_DB_PORT || 55432),
        user: "parkshare_benchmark",
        password: process.env.PS_BENCH_DB_PASSWORD,
        database: "parkshare_benchmark",
        application_name: "parkshare-benchmark-tool",
        connectionTimeoutMillis: 5000,
        max: 4,
    };
    if (!loopbackHost(config.host) || config.port !== 55432 || !config.password) {
        fail("Set PS_BENCH_DB_PASSWORD in benchmarks/.env.benchmark and use the isolated loopback port 55432.");
    }
    return config;
}

function localApiBase(value = process.env.PS_BENCH_API_URL || "http://127.0.0.1:5500") {
    let url;
    try { url = new URL(value); } catch { fail("API URL is invalid."); }
    if (url.protocol !== "http:" || !loopbackHost(url.hostname) || url.port !== "5500") {
        fail("API tests are restricted to http://127.0.0.1:5500 (or equivalent loopback host).");
    }
    return url.origin;
}

async function connectBenchmark() {
    const pool = new pg.Pool(databaseConfig());
    let result;
    try { result = await pool.query("SELECT current_database() AS name, inet_server_addr()::text AS address, inet_server_port() AS port"); }
    catch (error) { await pool.end(); fail(`Cannot connect to the local benchmark PostgreSQL (${error.code || error.name}).`); }
    const row = result.rows[0];
    if (row.name !== "parkshare_benchmark" || Number(row.port) !== 5432) {
        await pool.end();
        fail("Connected server identity did not match the isolated parkshare_benchmark database on loopback.");
    }
    return pool;
}

async function hasSeed(pool) {
    const { rows } = await pool.query("SELECT to_regclass('public.benchmark_seed_runs') IS NOT NULL AS exists");
    if (!rows[0].exists) return false;
    return (await pool.query("SELECT EXISTS(SELECT 1 FROM public.benchmark_seed_runs) AS seeded")).rows[0].seeded;
}

function accessToken(userId, refreshToken) {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith("replace-")) {
        fail("Set a private benchmark-only JWT_SECRET in backend/.env.benchmark.");
    }
    const sid = require("node:crypto").createHash("sha256").update(refreshToken).digest("hex");
    return jwt.sign({ userId, type: "access", sid }, process.env.JWT_SECRET, { expiresIn: "30m" });
}

function reportPath(prefix, suffix = "json") {
    const resultSet = process.env.PS_BENCH_RESULT_SET || "baseline";
    if (!new Set(["baseline", "optimized"]).has(resultSet)) {
        fail("PS_BENCH_RESULT_SET must be baseline or optimized.");
    }
    const dir = path.join(root, "results", resultSet);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return path.join(dir, `${prefix}-${stamp}.${suffix}`);
}

function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx" });
    return file;
}

module.exports = { root, backendRequire, pg, jwt, fail, databaseConfig, localApiBase, connectBenchmark, hasSeed, accessToken, reportPath, writeJson };
