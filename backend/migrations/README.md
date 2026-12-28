# Forward-only database migrations

Add new schema changes as immutable, numbered files named `NNNN_short_name.sql`. The deployment runner executes them in lexical order, each in a transaction, under a PostgreSQL advisory lock. Files must not contain their own `BEGIN`/`COMMIT`. It stores SHA-256 checksums and refuses to rerun modified applied migrations. Use expand/contract changes so old and new app images can overlap during rollback.

`database.sql` is a PostgreSQL schema dump and `phase1.sql` plus the other root SQL files are historical/local initialization changes. They are not replayed by `migrate.js`. The runner requires the existing core ParkShare tables and records a baseline without altering them. On a brand-new empty database, initialize the schema using the documented fresh-database process first; the migration runner intentionally refuses to bootstrap an empty database.

Run as a controlled one-off release step with the target database environment configured:

```sh
npm run db:migrate
```

Never run this against production until a verified backup exists and the new SQL has been reviewed against a disposable copy of the target schema/data. Migrations are forward-only; write a new corrective migration rather than editing an applied file.
