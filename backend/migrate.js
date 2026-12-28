require("./src/config/environment");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool } = require("pg");

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    max: 1,
    connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS || 5000),
});
const migrationDirectory = path.join(__dirname, "migrations");
const lockKey = "parkshare:schema-migrations:v1";

async function run() {
    const client = await pool.connect();
    let locked = false;
    try {
        await client.query("SELECT pg_advisory_lock(hashtext($1))", [lockKey]);
        locked = true;
        const required = await client.query(`
            SELECT name, to_regclass('public.' || name) IS NOT NULL AS present
            FROM unnest(ARRAY['users','parking_spaces','bookings','payments']) AS name
        `);
        const missing = required.rows.filter(row => !row.present).map(row => row.name);
        if (missing.length) {
            throw new Error(`ParkShare baseline schema is missing required tables: ${missing.join(", ")}. Initialize a disposable/fresh database using the documented schema process first.`);
        }

        await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
            migration_id text PRIMARY KEY,
            checksum char(64) NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now()
        )`);
        const applied = await client.query("SELECT migration_id, checksum FROM public.schema_migrations");
        const appliedById = new Map(applied.rows.map(row => [row.migration_id, row.checksum.trim()]));
        if (appliedById.size === 0) {
            await client.query("INSERT INTO public.schema_migrations(migration_id,checksum) VALUES ($1,$2)", ["0000_existing_schema_baseline", "existing-schema-baseline"]);
            console.log("Recorded existing ParkShare schema as baseline; no schema was altered.");
        }

        const names = (await fs.readdir(migrationDirectory))
            .filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name))
            .sort();
        for (const name of names) {
            const migrationId = name.slice(0, -4);
            const sql = await fs.readFile(path.join(migrationDirectory, name), "utf8");
            const checksum = crypto.createHash("sha256").update(sql).digest("hex");
            if (appliedById.has(migrationId)) {
                if (appliedById.get(migrationId) !== checksum) throw new Error(`Applied migration checksum changed: ${migrationId}`);
                continue;
            }
            await client.query("BEGIN");
            try {
                await client.query("SET LOCAL lock_timeout = '5s'");
                await client.query("SET LOCAL statement_timeout = '60s'");
                await client.query(sql);
                await client.query("INSERT INTO public.schema_migrations(migration_id,checksum) VALUES ($1,$2)", [migrationId, checksum]);
                await client.query("COMMIT");
                console.log(`Applied ${migrationId}`);
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            }
        }
        if (names.length === 0) console.log("No pending numbered migrations.");
    } finally {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => {});
        client.release();
        await pool.end();
    }
}

run().catch(error => {
    console.error("Database migration failed:", error.message);
    process.exitCode = 1;
});
