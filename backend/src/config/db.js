const { Pool } = require("pg");
const positiveIntegerFromEnv = require("./positiveIntegerEnv");
const fs = require("node:fs");

let ssl;
if (process.env.DB_SSL === "true") {
    const caFile = process.env.DB_SSL_CA_FILE?.trim();
    ssl = {
        rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== "false",
        ...(caFile ? { ca: fs.readFileSync(caFile, "utf8") } : {}),
    };
}

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
    max: positiveIntegerFromEnv("DB_POOL_MAX", 10),
    connectionTimeoutMillis: positiveIntegerFromEnv("DB_CONNECTION_TIMEOUT_MS", 5000),
    idleTimeoutMillis: positiveIntegerFromEnv("DB_IDLE_TIMEOUT_MS", 30000),
    ssl,
});

pool.on("connect", () => {
    console.log("PostgreSQL connected");
});

pool.on("error", (err) => {
    console.error("PostgreSQL error:", err.name);
});

module.exports = pool;
