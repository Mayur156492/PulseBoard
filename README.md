<div align="center">

# PulseBoard

### Real-Time Observability & Deterministic Incident Intelligence Platform

[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Fastify 5](https://img.shields.io/badge/Fastify-5.x-000000?style=for-the-badge&logo=fastify&logoColor=white)](https://fastify.dev/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Docker Ready](https://img.shields.io/badge/Docker-Ready-2496ED?style=for-the-badge&logo=docker&logoColor=white)](Dockerfile)

<p align="center">
  <strong>Self-hosted, zero-bloat observability that answers <em>what broke</em>, <em>why it broke</em>, and <em>what changed</em>—in real time.</strong>
</p>

[What It Is](#-what-is-pulseboard) · [How It Works](#-how-it-works) · [System Integration](#-using-pulseboard-on-real-systems) · [Hands-On Guide](#-how-to-use-it-5-minute-interactive-walkthrough) · [Dashboard Tour](#-dashboard-tour) · [API & WebSocket](#-api--websocket-reference) · [Applications & Impact](#-applications--real-world-impact) · [Deployment](#-production-deployment)

</div>

---

## 🎯 What Is PulseBoard?

Modern distributed systems fail in subtle, cascading ways. Heavyweight observability stacks often require clusters of databases, agents, and pipelines just to tell you a service stopped responding.

**PulseBoard** is a lightweight, production-grade observability and incident intelligence platform built as a single-runtime TypeScript monorepo (`Node >= 24`, Fastify 5, built-in `node:sqlite`, and React 19). It is engineered to answer the **three critical operational questions** the moment something goes wrong:

| Operational Question | How PulseBoard Answers It |
| :--- | :--- |
| **1. What is happening right now?** | Live service health (`healthy` / `stale` / `unknown`), heartbeat tracking, windowed telemetry rollups (`count`, `min`, `max`, `avg`, `p95`, `latest`), and typed WebSocket streaming. |
| **2. Why is it happening?** | Directed acyclic dependency topology (`DAG`) with automatic **upstream root-cause candidate isolation** and **downstream blast-radius mapping**, backed by structured incident evidence. |
| **3. What changed?** | Correlated **deployment & configuration change markers** overlaid against metric timelines, alongside deterministic incident history (`SERVICE_STALE` and `METRIC_THRESHOLD`). |

> [!IMPORTANT]
> **Deterministic by design:** PulseBoard intentionally keeps LLMs out of the critical incident-detection path. Every alert, threshold breach, staleness detection, and auto-resolution is 100% deterministic, reproducible, and backed by captured quantitative evidence.

### ✨ Core Capabilities

- **Live Heartbeat & Staleness Detection** — Automatically opens `SERVICE_STALE` incidents when services go silent and auto-resolves them on recovery.
- **Numeric Telemetry & Windowed Rollups** — Ingest any custom metric (`latency_ms`, `error_rate`, `queue_depth`, `cpu_pct`) with cursor-paginated history and instant `5m / 15m / 1h / 6h / 24h` rollups (`min`, `max`, `avg`, `p95`).
- **Deterministic Threshold Rules & Evidence** — Define rules (`gt`, `gte`, `lt`, `lte`, `windowMs`, `minSamples`) that open `METRIC_THRESHOLD` incidents with full evidence snapshots (initiating rule, observed average, sample count, and breached thresholds).
- **Dependency Topology & Blast Radius** — Model service-to-service dependencies with cycle/self-loop rejection, visualize live health on an interactive SVG graph, and instantly see `affectedUpstream` root-cause candidates.
- **Change Markers** — Record `deployment` and `config` markers from CI/CD pipelines so operators immediately see if a spike followed a release.
- **Maintenance Mutes & Webhook Alerts** — Suppress noisy notifications during planned maintenance windows and dispatch outbound incident webhooks with delivery logs and SSRF host/protocol controls.
- **Scoped Security** — Optional bearer authentication separating **operator tokens** (full control) from **per-service scoped ingestion tokens** (SHA-256 hashed at rest, revocable immediately).
- **Shareable Investigation URLs** — Every view, selected service, metric, time window, and incident is synchronized to the browser URL for one-click handoffs during on-call rotations.

---

## ⚙️ How It Works

### Architecture Overview

PulseBoard is organized into three strictly separated TypeScript workspaces:

- **`packages/shared` (`@pulseboard/shared`)** — Pure wire contracts, timestamp normalization, and runtime type guards shared by both API and Web (zero I/O).
- **`apps/api` (`@pulseboard/api`)** — Fastify 5 HTTP & WebSocket server backed by Node's native SQLite (`node:sqlite`) with deterministic SQL migrations (`001`–`011`).
- **`apps/web` (`@pulseboard/web`)** — React 19 + Vite operational dashboard with live WebSocket updates, interactive charts, SVG dependency graph, and light/dark themes.

```mermaid
flowchart LR
    subgraph Systems["Monitored Systems & CI/CD"]
        S1["Microservices / APIs"]
        S2["Background Workers / Cron"]
        S3["CI/CD Pipelines"]
    end

    subgraph API["PulseBoard API (@pulseboard/api)"]
        Auth["Auth & Rate Limit<br/>(Operator + Scoped Service Tokens)"]
        Ingest["HTTP Ingestion & Validation<br/>(Fastify 5 + Shared Schemas)"]
        Engine["Deterministic Incident Engine<br/>(SERVICE_STALE & METRIC_THRESHOLD)"]
        DB[("SQLite (node:sqlite)<br/>Migrations 001–011")]
        Hub["Realtime EventHub<br/>(/ws Typed Stream)"]
        Notify["Webhook Dispatcher<br/>(Mute-Aware + Delivery Log)"]
    end

    subgraph UI["PulseBoard Web (@pulseboard/web)"]
        Dash["React 19 Dashboard<br/>Overview · Dependencies · Incidents · Notifications"]
    end

    S1 -- "Heartbeats & Metrics" --> Auth
    S2 -- "Heartbeats & Metrics" --> Auth
    S3 -- "Change Markers" --> Auth
    Auth --> Ingest
    Ingest --> DB
    Ingest --> Engine
    Engine --> DB
    Engine --> Hub
    Engine --> Notify
    Hub -- "Live JSON Frames" --> Dash
    Dash -- "REST Queries & Rule/Mute Actions" --> Auth
    Notify -- "Incident Webhooks" --> Ext["Slack / PagerDuty / Custom Webhook"]
```

### Incident Detection & Resolution Lifecycle

Every incoming heartbeat or metric measurement passes through a deterministic evaluation pipeline with **server-normalized epoch millisecond timestamps** (preventing client clock skew from corrupting windows or ordering):

```mermaid
sequenceDiagram
    participant Svc as Monitored Service
    participant API as PulseBoard API
    participant Engine as Deterministic Engine
    participant DB as SQLite Store
    participant WS as WebSocket Hub & Webhooks
    participant UI as Operator Dashboard

    Svc->>API: POST /services/:id/measurements (metric, value)
    API->>API: Validate schema & normalize server timestamp
    API->>DB: Persist measurement
    API->>Engine: Evaluate threshold rules over windowMs
    alt Windowed average breaches rule (and count >= minSamples)
        Engine->>DB: Open METRIC_THRESHOLD incident + capture evidence
        Engine->>WS: Emit incident.opened event
        WS->>UI: Real-time banner & incident list update
        opt Service not muted & webhook enabled
            WS-->>WS: Dispatch outbound webhook & log delivery
        end
    else Metric returns within healthy bounds
        Engine->>DB: Auto-resolve open incident (set resolvedAt)
        Engine->>WS: Emit incident.resolved event
        WS->>UI: Update incident status live
    end
```

<details>
<summary><strong>🔒 Architectural Invariants & Reliability Guarantees (Click to expand)</strong></summary>

1. **Zero direct DB access from UI** — All state flows through validated HTTP and WebSocket contracts.
2. **Strict boundary validation** — Request bodies, query parameters, responses, and WebSocket frames are validated at runtime.
3. **Explicit resource ownership** — No hidden global singletons; SQLite connections, schedulers, event hubs, and sockets have deterministic graceful shutdown cleanup.
4. **Server-normalized time** — All persisted and emitted timestamps use server-normalized epoch milliseconds so pagination cursors and rollups remain strictly ordered.
5. **DAG integrity** — Dependency edges reject self-loops, duplicates, and circular graphs at write time.
6. **SSRF-safe webhooks** — Webhook dispatch enforces configurable HTTPS-only and host allowlist policies (`WEBHOOK_ALLOW_HTTP`, `WEBHOOK_ALLOWED_HOSTS`).

</details>

---

## 🔌 Using PulseBoard on Real Systems

PulseBoard is **agentless by design**—any system that can make an HTTP `POST` request (containers, VMs, serverless functions, cron jobs, edge devices, or CI/CD runners) can report to PulseBoard with zero proprietary SDK lock-in.

### Onboarding Checklist for a Production Service

- [ ] Register the service via the Dashboard or `POST /services` and note its `serviceId`.
- [ ] *(When `AUTH_ENABLED=true`)* Issue a scoped service token via `POST /services/:serviceId/tokens` and store it in your service's secret manager.
- [ ] Add a lightweight background heartbeat (`POST /services/:serviceId/heartbeats`) every 15–30 seconds.
- [ ] Push key Golden Signals (`latency_ms`, `error_rate`, `cpu_pct`, `queue_depth`) to `POST /services/:serviceId/measurements`.
- [ ] Declare upstream dependencies (`POST /services/:serviceId/dependencies`) so blast radius and root-cause analysis work automatically.
- [ ] Add a 1-line `curl` step in your CI/CD pipeline to emit a `deployment` change marker on every release.
- [ ] Configure deterministic threshold rules and an outbound webhook endpoint.

### Ready-to-Use System Integration Recipes

<details>
<summary><strong>🟦 Node.js / TypeScript Service (Heartbeat + Metric Reporter)</strong></summary>

```ts
const PULSEBOARD_URL = process.env.PULSEBOARD_URL ?? 'http://127.0.0.1:3000';
const SERVICE_ID = process.env.PULSEBOARD_SERVICE_ID!;
const SERVICE_TOKEN = process.env.PULSEBOARD_SERVICE_TOKEN; // optional in dev

const headers: Record<string, string> = {
  'Content-Type': 'application/json',
  ...(SERVICE_TOKEN ? { Authorization: `Bearer ${SERVICE_TOKEN}` } : {}),
};

// 1. Periodic heartbeat (every 20s)
const heartbeatTimer = setInterval(() => {
  fetch(`${PULSEBOARD_URL}/services/${SERVICE_ID}/heartbeats`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ timestamp: Date.now() }),
  }).catch((err) => console.error('PulseBoard heartbeat failed:', err));
}, 20_000);

// 2. Push a numeric metric (e.g., from HTTP middleware or job runner)
export async function reportMetric(metric: string, value: number) {
  await fetch(`${PULSEBOARD_URL}/services/${SERVICE_ID}/measurements`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ metric, value, timestamp: Date.now() }),
  });
}

// 3. Clean up on graceful shutdown
process.on('SIGTERM', () => clearInterval(heartbeatTimer));
```

</details>

<details>
<summary><strong>🐍 Python Worker / FastAPI / ML Job Reporter</strong></summary>

```python
import os, time, requests

BASE = os.environ.get("PULSEBOARD_URL", "http://127.0.0.1:3000")
SERVICE_ID = os.environ["PULSEBOARD_SERVICE_ID"]
TOKEN = os.environ.get("PULSEBOARD_SERVICE_TOKEN")
HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}

def send_heartbeat():
    requests.post(
        f"{BASE}/services/{SERVICE_ID}/heartbeats",
        json={"timestamp": int(time.time() * 1000)},
        headers=HEADERS,
        timeout=3,
    )

def record_metric(metric: str, value: float):
    requests.post(
        f"{BASE}/services/{SERVICE_ID}/measurements",
        json={"metric": metric, "value": value, "timestamp": int(time.time() * 1000)},
        headers=HEADERS,
        timeout=3,
    )
```

</details>

<details>
<summary><strong>🐧 Linux / Cron / systemd Host Heartbeat (Bash)</strong></summary>

Drop this into a cron job or `systemd` timer to monitor bare-metal servers, backup jobs, or edge devices:

```bash
#!/usr/bin/env bash
set -euo pipefail

PULSEBOARD_URL="https://pulseboard.internal"
SERVICE_ID="your-21-char-service-id"
TOKEN="your-scoped-service-token"

# Send heartbeat
curl -fsS -X POST "${PULSEBOARD_URL}/services/${SERVICE_ID}/heartbeats" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{}' >/dev/null

# Report 1-minute CPU load average
LOAD_1M=$(awk '{print $1}' /proc/loadavg)
curl -fsS -X POST "${PULSEBOARD_URL}/services/${SERVICE_ID}/measurements" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d "{\"metric\":\"cpu_load_1m\",\"value\":${LOAD_1M}}" >/dev/null
```

</details>

<details>
<summary><strong>🚀 CI/CD Pipeline Release Marker (GitHub Actions)</strong></summary>

Automatically annotate PulseBoard's timeline whenever you deploy so operators can immediately correlate regressions with releases:

```yaml
- name: Record PulseBoard deployment marker
  run: |
    curl -fsS -X POST "${{ secrets.PULSEBOARD_URL }}/services/${{ vars.PULSEBOARD_SERVICE_ID }}/markers" \
      -H "Authorization: Bearer ${{ secrets.PULSEBOARD_OPERATOR_TOKEN }}" \
      -H "Content-Type: application/json" \
      -d '{
        "kind": "deployment",
        "title": "Deploy ${{ github.repository }}",
        "version": "${{ github.sha }}"
      }'
```

</details>

---

## 🚀 How to Use It: 5-Minute Interactive Walkthrough

### Prerequisites

- **Node.js `>= 24`** (uses Node's built-in `node:sqlite` module—no native C++ build toolchain required)
- **npm** (comes with Node 24)

### 1. Clone, Configure & Launch

```bash
# Install workspace dependencies
npm install

# Copy example environment configuration
cp .env.example apps/api/.env

# Start both the Fastify API (port 3000) and React Web Dashboard (port 5173)
npm run dev
```

Open **[http://localhost:5173](http://localhost:5173)** in your browser.
The API automatically initializes and migrates SQLite at `apps/api/data/pulseboard.sqlite` on first startup.

> [!TIP]
> Local development runs with `AUTH_ENABLED=false` for instant exploration. To test production authentication locally, set `AUTH_ENABLED=true` and `AUTH_OPERATOR_TOKEN=my-super-secret-operator-token` (at least 16 characters) in `apps/api/.env`, then sign in via the Dashboard's operator prompt.

---

### 2. Try an End-to-End Live Incident Simulation

Keep **[http://localhost:5173](http://localhost:5173)** open side-by-side with your terminal and expand each step below to watch PulseBoard react in real time over WebSockets.

<details open>
<summary><strong>Step 1 — Register two services and connect their dependency</strong></summary>

```bash
# Register an upstream database service
DB_SVC=$(curl -sS -X POST http://127.0.0.1:3000/services \
  -H "Content-Type: application/json" \
  -d '{"name":"orders-db","description":"Primary PostgreSQL cluster"}' | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.id);")

# Register a downstream API service
API_SVC=$(curl -sS -X POST http://127.0.0.1:3000/services \
  -H "Content-Type: application/json" \
  -d '{"name":"checkout-api","description":"Public checkout service"}' | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.id);")

echo "DB_SVC=$DB_SVC  API_SVC=$API_SVC"

# Declare that checkout-api depends on orders-db
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/dependencies" \
  -H "Content-Type: application/json" \
  -d "{\"dependsOnServiceId\":\"${DB_SVC}\"}"
```

*Watch the **Overview** and **Dependencies** tabs update immediately!*

</details>

<details>
<summary><strong>Step 2 — Send heartbeats and create a deterministic latency rule</strong></summary>

```bash
# Mark both services healthy with heartbeats
curl -sS -X POST "http://127.0.0.1:3000/services/${DB_SVC}/heartbeats" -H "Content-Type: application/json" -d '{}'
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/heartbeats" -H "Content-Type: application/json" -d '{}'

# Alert when checkout-api average latency_ms > 250ms over a 5-minute window (min 2 samples)
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/rules" \
  -H "Content-Type: application/json" \
  -d '{
    "metric": "latency_ms",
    "operator": "gt",
    "threshold": 250,
    "windowMs": 300000,
    "minSamples": 2
  }'
```

</details>

<details>
<summary><strong>Step 3 — Record a deployment marker and trigger a live incident</strong></summary>

```bash
# Record a release marker
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/markers" \
  -H "Content-Type: application/json" \
  -d '{"kind":"deployment","title":"Release checkout v2.4.0","version":"2.4.0"}'

# Push high-latency measurements that breach the > 250ms rule
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/measurements" \
  -H "Content-Type: application/json" \
  -d '{"metric":"latency_ms","value":310}'

curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/measurements" \
  -H "Content-Type: application/json" \
  -d '{"metric":"latency_ms","value":420}'
```

*Result:* PulseBoard immediately opens a `METRIC_THRESHOLD` incident with structured `evidence` (`observedAvg: 365`, `threshold: 250`, `sampleCount: 2`), pushes `incident.opened` over WebSocket, lights up the **Active Issues Banner**, and lets you jump straight from the incident card to the exact metric chart & deployment marker.

</details>

<details>
<summary><strong>Step 4 — Inspect blast radius, mute for maintenance, and verify recovery</strong></summary>

```bash
# Check upstream root-cause candidates & downstream blast radius
curl -sS "http://127.0.0.1:3000/services/${API_SVC}/impact"

# Mute notifications for checkout-api for 15 minutes during hotfix rollout
MUTED_UNTIL=$(node -e "console.log(Date.now() + 900000)")
curl -sS -X POST "http://127.0.0.1:3000/services/${API_SVC}/mute" \
  -H "Content-Type: application/json" \
  -d "{\"mutedUntil\":${MUTED_UNTIL},\"reason\":\"Rolling back v2.4.0 hotfix\"}"

# End maintenance mute early
curl -sS -X DELETE "http://127.0.0.1:3000/services/${API_SVC}/mute"
```

</details>

---

## 🖥️ Dashboard Tour

The React 19 web interface is organized into four focused operational views, all synchronized to shareable URL query parameters (`?view=overview&service=...&metric=...&window=1h`):

| View | Purpose & Interactive Features |
| :--- | :--- |
| **Overview** | Live service directory, health status badges (`healthy` / `stale` / `unknown`), active issues banner, live WebSocket activity feed, service detail panel with `5m–24h` metric charts, `p95/avg/min/max` rollups, threshold rule CRUD, change markers, and maintenance mutes. |
| **Dependencies** | Interactive SVG service dependency graph showing live node health, open incident counts, directed edges, and click-to-inspect upstream/downstream impact analysis. |
| **Incidents** | Filterable, cursor-paginated timeline of open and resolved `SERVICE_STALE` and `METRIC_THRESHOLD` incidents with expandable quantitative evidence cards and one-click links back to the offending metric chart. |
| **Notifications** | Configure outbound incident webhook URLs, toggle delivery on/off, fire a live test webhook, and inspect the recent delivery log with HTTP status codes and error diagnostics. |

---

## 📡 API & WebSocket Reference

<details>
<summary><strong>🩺 Health, Readiness & Authentication</strong></summary>

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Liveness probe |
| `GET` | `/ready` | Readiness probe (verifies SQLite connectivity & migration state) |
| `GET` | `/auth/status` | Returns whether auth is enabled and the caller's resolved role |
| `POST` | `/services/:serviceId/tokens` | Issue a scoped service ingestion token (plaintext returned once; SHA-256 stored) |
| `GET` | `/services/:serviceId/tokens` | List active/revoked token metadata for a service |
| `DELETE` | `/services/:serviceId/tokens/:tokenId` | Immediately revoke a scoped service token |

</details>

<details>
<summary><strong>💓 Services & Heartbeats</strong></summary>

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/services` | Register a new service (`name`, optional `description`) |
| `GET` | `/services` | List all registered services |
| `GET` | `/services/:serviceId` | Service details, latest heartbeat, and computed status (`healthy` / `stale` / `unknown`) |
| `POST` | `/services/:serviceId/heartbeats` | Record a heartbeat and run deterministic staleness/recovery evaluation |

</details>

<details>
<summary><strong>📊 Telemetry, Rollups & Threshold Rules</strong></summary>

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/services/:serviceId/measurements` | Ingest a numeric measurement and evaluate metric threshold rules |
| `GET` | `/services/:serviceId/measurements` | Deterministic cursor-paginated measurements (`metric`, `from`, `to`, `limit`, `cursor`) |
| `GET` | `/services/:serviceId/metrics/summary` | Windowed metric rollups (`count`, `min`, `max`, `avg`, `p95`, `latestValue`) |
| `POST` | `/services/:serviceId/rules` | Create or update a threshold rule (`metric`, `operator`, `threshold`, `windowMs`, `minSamples`) |
| `GET` | `/services/:serviceId/rules` | List threshold rules for a service |
| `DELETE` | `/services/:serviceId/rules/:ruleId` | Delete a threshold rule |

</details>

<details>
<summary><strong>🚨 Incidents, Dependencies, Change Markers, Mutes & Webhooks</strong></summary>

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/incidents` | Cursor-paginated incident history (`status`, `serviceId`, `limit`, `cursor`) |
| `GET` | `/incidents/:incidentId` | Inspect a single incident including structured breach `evidence` |
| `GET` | `/dependencies/graph` | Full service topology graph with live status and open incident counts |
| `POST` | `/services/:serviceId/dependencies` | Add directed dependency edge (rejects self-loops, duplicates, and cycles) |
| `DELETE` | `/services/:serviceId/dependencies/:dependsOnServiceId` | Remove a dependency edge |
| `GET` | `/services/:serviceId/impact` | Upstream dependencies, downstream blast radius, and `affectedUpstream` root-cause candidates |
| `POST` | `/services/:serviceId/markers` | Record a `deployment` or `config` change marker |
| `GET` | `/services/:serviceId/markers` | List change markers (`from`, `to`, `limit`) |
| `GET` | `/services/:serviceId/mute` | Read active maintenance mute for a service |
| `POST` | `/services/:serviceId/mute` | Create a maintenance mute (`mutedUntil`, optional `reason`) |
| `DELETE` | `/services/:serviceId/mute` | End an active maintenance mute early |
| `GET` | `/notifications/config` | Read current outbound webhook configuration |
| `PUT` | `/notifications/config` | Update webhook URL and enabled state |
| `POST` | `/notifications/test` | Send a test webhook notification and return delivery result |
| `GET` | `/notifications/deliveries` | List recent webhook delivery attempts (`limit`) |

</details>

<details>
<summary><strong>⚡ Real-Time WebSocket Stream (<code>GET /ws</code>)</strong></summary>

Connect to `ws://<host>:3000/ws` (enforces origin allowlist, connection limits, payload caps, and operator bearer auth when `AUTH_ENABLED=true`).

- **Client → Server frames:**
  - `{"type":"ping"}` — Keep-alive check (responds with `pong`).
  - `{"type":"subscribe"}` or `{"type":"subscribe","serviceId":"<id>"}` — Scope live events to all services or a single service.
- **Server → Client frames:**
  - `connected`, `pong`, `error` (`INVALID_MESSAGE` | `MESSAGE_TOO_LARGE`)
  - `service.registered`, `service.heartbeat`, `measurement.created`, `incident.opened`, `incident.resolved`

</details>

---

## 🌍 Applications & Real-World Impact

### Where PulseBoard Shines

- **Microservice & API Fleets** — Track API latency, error rates, and inter-service dependencies so when a database or auth service degrades, teams immediately see the upstream root cause instead of chasing 12 downstream symptoms.
- **Background Workers, Queues & Cron Jobs** — Catch silent worker crashes or stuck batch jobs via `SERVICE_STALE` heartbeat monitoring and queue-depth threshold rules.
- **Release & Deployment Verification** — Pair CI/CD change markers with `p95` latency rollups to verify new deployments in minutes and trigger rollbacks with objective evidence.
- **Self-Hosted, Edge & Homelab Infrastructure** — Run complete real-time observability on a single low-memory container or small VM without managing Prometheus, Grafana, Alertmanager, and Elasticsearch.
- **Platform Engineering & On-Call Operations** — Give small-to-mid-sized teams an opinionated, deterministic incident board with shareable investigation links, maintenance windows, and webhook integrations.

### Operational Impact

| Impact Area | How PulseBoard Moves the Needle |
| :--- | :--- |
| **Lower MTTR (Mean Time to Recovery)** | Dependency impact analysis (`affectedUpstream`) and deployment change markers narrow root-cause triage from tens of minutes to seconds. |
| **Reduced Alert Fatigue** | Windowed averages with `minSamples`, deterministic auto-resolution, and per-service maintenance mutes eliminate flapping and planned-downtime noise. |
| **Minimal Infrastructure Footprint** | Built on Node 24 + `node:sqlite` in a single non-root Alpine container—zero external database servers or message brokers to operate. |
| **Auditable Postmortems** | Every `METRIC_THRESHOLD` incident persists the exact rule, observed average, window, and sample count that triggered it—eliminating guesswork during incident reviews. |
| **Strong Security Posture by Default** | Scoped SHA-256 ingestion tokens mean a compromised service can only report its own telemetry, never mutate rules, dependencies, or other services. |

---

## 🐳 Production Deployment

PulseBoard ships with a multi-stage [Dockerfile](Dockerfile) and [docker-compose.yml](docker-compose.yml) configured for non-root execution, persistent SQLite storage (`/data/pulseboard.sqlite`), health checks, bearer auth, and fixed-window HTTP rate limiting.

```bash
export AUTH_OPERATOR_TOKEN="replace-with-a-strong-random-token"
docker compose up -d --build
```

Build the static web dashboard bundle (`apps/web/dist`) pointing at your deployed API origin:

```bash
VITE_API_BASE_URL=https://api.example.com npm run build -w @pulseboard/web
```

<details>
<summary><strong>⚙️ Environment Variables Reference (Click to expand)</strong></summary>

All variables are strictly validated on startup by [`apps/api/src/config.ts`](apps/api/src/config.ts) (fail-fast on invalid values):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | Bind interface and HTTP/WS port |
| `LOG_LEVEL` | `info` | Pino log level (`trace` .. `silent`) |
| `DATABASE_FILE` | `./data/pulseboard.sqlite` | SQLite file path (or `:memory:`) |
| `DATABASE_AUTO_MIGRATE` | `true` | Automatically apply pending SQL migrations (`001`–`011`) on boot |
| `CORS_ENABLED` / `CORS_ORIGINS` | `true` / `http://localhost:5173` | Explicit comma-separated CORS & WS origin allowlist |
| `AUTH_ENABLED` | `false` | Require operator & scoped service bearer tokens (`true` in Docker Compose) |
| `AUTH_OPERATOR_TOKEN` | *(unset)* | Required (`>= 16` chars) when `AUTH_ENABLED=true` |
| `RATE_LIMIT_ENABLED` | `true` in prod | Per-IP fixed-window rate limiter (`/health` and `/ready` exempt) |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `300` / `60000` | Max requests per window per IP |
| `WEBHOOK_ALLOW_HTTP` | `false` | Allow plain `http://` webhook targets (HTTPS required by default) |
| `WEBHOOK_ALLOWED_HOSTS` | *(empty)* | Optional comma-separated host allowlist for outbound webhooks |
| `VITE_API_BASE_URL` | `http://127.0.0.1:3000` | Build-time API origin consumed by `@pulseboard/web` |

</details>

---

## 🧪 Verification & Development Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Runs shared build, Fastify API (`tsx watch`), and Vite dev server concurrently |
| `npm run verify` | Full verification gate: `typecheck` → `lint` → `test` → `build` across all workspaces |
| `npm run typecheck` | Strict TypeScript checking across `@pulseboard/shared`, `@pulseboard/api`, and `@pulseboard/web` |
| `npm run lint` | ESLint across the entire monorepo |
| `npm run test` | Vitest unit & integration suites across all three workspaces |
| `npm run test:e2e` | Playwright headless Chromium browser E2E suite ([`e2e/dashboard.spec.ts`](e2e/dashboard.spec.ts)) |
| `npm run build` | Production build for shared contracts, API (`dist/`), and static web bundle |

---

<details>
<summary><strong>❓ Quick Troubleshooting & FAQ</strong></summary>

- **Why does startup fail with `ConfigError`?**
  PulseBoard validates all environment variables once at startup and reports every issue together. Check that `AUTH_OPERATOR_TOKEN` is at least 16 characters whenever `AUTH_ENABLED=true`, and that `CORS_ORIGINS` is non-empty when `CORS_ENABLED=true`.
- **Why does `npm install` or `npm run dev` require Node 24+?**
  PulseBoard uses Node's built-in `node:sqlite` module so there are no native addon compilation issues across Linux, macOS, and Windows.
- **How do I reset my local database?**
  Stop the dev server and delete `apps/api/data/pulseboard.sqlite` (plus any `-wal` / `-shm` files). On next boot, migrations `001`–`011` will recreate a fresh database automatically.

</details>
