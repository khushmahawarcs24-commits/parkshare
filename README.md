# ParkShare

ParkShare is a parking marketplace prototype for discovering spaces, reserving time slots, and managing listings and bookings. It combines a React web app with an Express API, PostgreSQL persistence, Redis caching and rate limits, and background workers.

## Features and stack

- Search parking listings and view availability, routes, and photos
- Manage bookings, vehicles, owner listings, and notifications
- Payment workflow and webhook handling with Razorpay integration points
- Admin tools for moderation and operational dashboards
- React 19, Vite, Leaflet, and Nginx
- Node.js, Express 5, PostgreSQL, Redis, and BullMQ
- Docker Compose for local services

## Architecture

Browser (React and Vite) -> Express API -> PostgreSQL
                                      -> Redis cache and rate limits
                                      -> BullMQ queues -> background workers

The browser talks to the API. PostgreSQL stores marketplace and booking data. Redis supports short-lived search caching, rate limiting, and BullMQ queues. Workers handle asynchronous booking and notification tasks.

## Run locally with Docker

Prerequisites: Docker Desktop with Compose, Git, and PowerShell on Windows (or a shell that can run Docker Compose).

1. Clone the repository.
2. Create the private Compose env file: New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\ParkShare"; Copy-Item .env.example "$env:LOCALAPPDATA\ParkShare\compose.env"
3. Copy backend/.env.example to backend/.env.
4. Edit the private Compose env file and backend/.env. Set unique values for PS_DB_PASSWORD and JWT_SECRET. Payment and Cloudinary credentials are optional until those integrations are used.
5. Start the app with: docker compose --env-file "$env:LOCALAPPDATA\ParkShare\compose.env" up -d --build --wait

On other platforms, pass the path to your private Compose env file with --env-file. The web app is available at http://127.0.0.1:3000; the API is at http://127.0.0.1:5000. Stop services with docker compose down. Named data volumes remain in place.

For local development without Docker, install the frontend and backend dependencies with npm ci in each directory. Start PostgreSQL and Redis separately, configure backend/.env, then run npm run dev in frontend and npm start in backend.

## Tests and build

From frontend, run npm ci, npm run lint, and npm run build. From backend, run npm ci and npm run test:metrics. The backend command runs the available Node.js unit tests. The frontend build does not require external service credentials.

## Verified local benchmark evidence

Sanitized results and methodology are in benchmarks/RESULTS.md. Those figures come from finite synthetic tests on one local host and do not represent customer traffic or production capacity. Raw timestamped benchmark dumps are intentionally excluded.

## Known limitations

- The Docker Compose setup is for local development and binds published ports to loopback; it does not configure public hosting or TLS.
- Payment and hosted image integrations need valid provider credentials.
- The benchmark suite uses synthetic data and a single host. Its concurrency checks cover encoded scenarios, not every possible race or deployment topology.
- Backend tests are targeted unit tests; a complete database-backed integration suite is not included.

## Configuration and security

Keep .env files private. Start from the included examples and use unique local secrets. Do not put real credentials, customer records, database backups, or raw benchmark output in this repository.
