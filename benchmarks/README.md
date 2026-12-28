# Benchmark suite

Scripts here use a dedicated local Docker Compose project and synthetic records. They are for repeatable local experiments and are not required to run the application.

Copy benchmark-env.example to .env.benchmark and choose local random secrets before starting the isolated benchmark stack. From the repository root, run .\benchmarks\run-local-benchmarks.ps1 -Profile small.

The small profile seeds synthetic users, spaces, availability, bookings, payments, and reviews, then runs query-plan, HTTP, booking-concurrency, lifecycle, and synthetic webhook checks. Full HTTP sweeps can take a long time. Read RESULTS.md for verified findings and limits. Do not point these scripts at production data.
