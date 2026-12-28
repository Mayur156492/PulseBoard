# PulseBoard

> Real-Time Observability & Incident Intelligence Platform

PulseBoard is a production-style observability platform designed to answer three operational questions:

1. **What is happening right now?** — Live service health, heartbeats, telemetry rollups, and real-time WebSocket updates.
2. **Why is it happening?** — Service dependency topology and upstream root-cause impact detection.
3. **What changed?** — Deterministic incident history (`SERVICE_STALE` and `METRIC_THRESHOLD`) with cursor-paginated telemetry.

---

## Project Status

**Status:** v1 Complete (Milestones M1–M10)

All core backend, shared contract, real-time WebSocket, authentication, and web dashboard milestones are implemented and verified.

---

## Architecture

PulseBoard is a TypeScript monorepo (`Node >= 24`) with three workspaces:

- **`packages/shared` (`@pulseboard/shared`)** — Pure wire contracts, timestamp normalization, and runtime type guards shared between API and Web (no I/O or database access).
- **`apps/api` (`@pulseboard/api`)** — Fastify 5 HTTP + WebSocket API backed by Node's built-in SQLite (`node:sqlite`) with deterministic SQL migrations (`001`–`007`).
- **`apps/web` (`@pulseboard/web`)** — React 19 + Vite operational dashboard with live WebSocket streaming, service detail & telemetry rollups, threshold rule management, SVG dependency topology, incident history, and operator sign-in.

### Key Architectural Invariants

- **Deterministic incident detection:** Zero LLMs in the critical detection path (`SERVICE_STALE` heartbeat detector and `METRIC_THRESHOLD` windowed average evaluator).
- **Explicit schemas everywhere:** HTTP bodies, query params, responses, and WebSocket frames are validated at runtime.
- **Explicit resource ownership:** No global singletons; databases, schedulers, event hubs, and sockets have explicit owners and deterministic shutdown cleanup.
- **Server-normalized timestamps:** All stored and emitted timestamps are server-normalized epoch milliseconds.

---

## Quickstart

### 1. Install dependencies

```bash
npm install
```

### 2. Configure local environment

Copy `.env.example` to `apps/api/.env`:

```bash
cp .env.example apps/api/.env
```

Default development settings:
- API: `http://127.0.0.1:3000` (auto-migrates SQLite at `apps/api/data/pulseboard.sqlite`)
- Web Dashboard: `http://localhost:5173`
- CORS allowlist: `http://localhost:5173`
- Auth: `AUTH_ENABLED=false` locally (set `AUTH_ENABLED=true` and `AUTH_OPERATOR_TOKEN` >= 16 chars to enable bearer authentication)

### 3. Run in development

```bash
npm run dev
```

Open **http://localhost:5173** in your browser.

---

## Verification & Scripts

| Command | Description |
| :--- | :--- |
| `npm run verify` | Runs `typecheck`, `lint`, `test`, and `build` across all workspaces |
| `npm run typecheck` | TypeScript strict type-checking across all workspaces |
| `npm run lint` | ESLint across the monorepo |
| `npm run test` | Vitest suites across `@pulseboard/shared`, `@pulseboard/api`, and `@pulseboard/web` |
| `npm run test:e2e` | Playwright headless Chromium browser E2E suite (`e2e/dashboard.spec.ts`) |
| `npm run build` | Builds shared library, API (`dist/`), and Vite production web bundle |

---

## API & WebSocket Surface

### Health & Auth
- `GET /health` — Liveness probe
- `GET /ready` — Readiness probe (database + migration status)
- `GET /auth/status` — Current auth mode and caller role
- `POST /services/:serviceId/tokens` — Issue a scoped service ingestion token (plaintext returned once; SHA-256 hash stored)
- `GET /services/:serviceId/tokens` — List token metadata
- `DELETE /services/:serviceId/tokens/:tokenId` — Revoke a service token immediately

### Services & Heartbeats
- `POST /services` — Register a service
- `GET /services` — List registered services
- `GET /services/:serviceId` — Service detail, latest heartbeat, and status (`healthy` | `stale` | `unknown`)
- `POST /services/:serviceId/heartbeats` — Record a heartbeat and trigger deterministic incident evaluation

### Telemetry, Rollups & Threshold Rules
- `POST /services/:serviceId/measurements` — Ingest a numeric measurement and evaluate metric threshold rules
- `GET /services/:serviceId/measurements` — Deterministic cursor-paginated measurement listing (`metric`, `from`, `to`, `limit`, `cursor`)
- `GET /services/:serviceId/metrics/summary` — Windowed metric rollups (`count`, `min`, `max`, `avg`, `p95`, `latestValue`)
- `POST /services/:serviceId/rules` — Create/update a deterministic threshold rule (`gt`, `gte`, `lt`, `lte`, `windowMs`, `minSamples`)
- `GET /services/:serviceId/rules` — List threshold rules for a service
- `DELETE /services/:serviceId/rules/:ruleId` — Delete a threshold rule

### Incidents & Dependencies
- `GET /incidents` — Cursor-paginated incident history (`status`, `serviceId`, `limit`, `cursor`)
- `GET /incidents/:incidentId` — Inspect a single incident
- `GET /dependencies/graph` — Full service dependency topology with live status and open incident counts
- `POST /services/:serviceId/dependencies` — Add a directed dependency edge (rejects self-loops, duplicates, and cycles)
- `DELETE /services/:serviceId/dependencies/:dependsOnServiceId` — Remove a dependency edge
- `GET /services/:serviceId/impact` — Upstream dependencies, downstream blast radius, and `affectedUpstream` root-cause candidates

### Real-Time WebSocket
- `GET /ws` — Typed JSON event stream (`connected`, `pong`, `error`, `service.registered`, `service.heartbeat`, `measurement.created`, `incident.opened`, `incident.resolved`) supporting `ping` and optional service-scoped `subscribe` messages. Enforces origin allowlist, connection limits, payload caps, and operator auth when `AUTH_ENABLED=true`.

---

## Production Deployment

PulseBoard ships with a multi-stage [Dockerfile](Dockerfile) and [docker-compose.yml](docker-compose.yml) configured for non-root execution, persistent SQLite storage (`/data/pulseboard.sqlite`), health checks, bearer auth, and HTTP rate limiting:

```bash
export AUTH_OPERATOR_TOKEN="replace-with-strong-random-token"
docker compose up -d --build
```

Build the static web dashboard bundle (`apps/web/dist`) with `VITE_API_BASE_URL` pointing to your deployed API origin:

```bash
VITE_API_BASE_URL=https://api.example.com npm run build -w @pulseboard/web
```

