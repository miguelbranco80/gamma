# `examples/scheduler` — Full Host-App Integration

A standalone TypeScript HTTP microservice (Node 24, zero external runtime npm dependencies) showing how a `.gamma` control plane integrates into a real application.

## What `.gamma` owns vs. what TypeScript owns

| Layer | File | Responsibility |
| --- | --- | --- |
| **Control plane** | [`gamma/task-scheduler.gamma`](gamma/task-scheduler.gamma) | Durable states (`v1`/`v2` + `migrate`), `linear type ChildHandle`, `external` boundaries, timeouts, and safety/liveness `contract`. Single source of truth for both generated TS and generated TLA+. |
| **Generated artifacts** | [`src/generated/task-scheduler.ts`](src/generated/task-scheduler.ts) · [`src/generated/tla/TaskScheduler.tla`](src/generated/tla/TaskScheduler.tla) | Pure TypeScript `MachineDefinition` compiled by `gamma-bet1 build`, plus TLA+ spec + `.cfg` compiled by `gamma-bet1 tla` for TLC verification. |
| **Runtime boundary** | [`src/runtime.ts`](src/runtime.ts) | 15-line re-export wrapper around the shared transactional-outbox SQLite runner (`WAL`, `synchronous=FULL`). |
| **Host I/O adapter** | [`src/host-adapter.ts`](src/host-adapter.ts) | ~120 lines mapping `Host.log*` to structured JSON stdout and `ChildRuntime.*` to real HTTP `fetch()` calls with per-send timeouts and graceful shutdown aborts. |
| **Background pump** | [`src/pump-loop.ts`](src/pump-loop.ts) | `wake()`-driven background loop scanning active SQLite instances, dispatching `RunnableNow` work concurrently, and sleeping until the earliest `DueAt` timer. |
| **HTTP API** | [`src/server.ts`](src/server.ts) | Real `node:http` server (`POST /tasks`, `/approve`, `/cancel`, `/ping`, `GET /tasks/:id`, `GET /health`) returning `202 Accepted` on durable commit without coupling HTTP latency to remote worker calls. |
| **External worker** | [`src/child-worker.ts`](src/child-worker.ts) | Separate HTTP service (`/run`, `/probe`, `/cancel`, `/stats`) representing the remote child runtime. |

## Quick commands

Run from `examples/scheduler/` (requires Node 24+ and the built `gamma-bet1` binary from `03-bench/exp1-scheduler`):

```bash
# 1. Static check, TypeScript codegen, TLA+ export, strict TS check
npm run check:gamma
npm run build:gamma
npm run tla:gamma
npm run check:ts

# 2. Run TLC model checker on the generated TaskScheduler.tla (requires JDK + tools/tla2tools.jar or TLC_JAR)
npm run verify:tla

# 3. Run all 3 end-to-end integration tests (including real OS SIGKILL crash/restart)
npm test
```

## Manual `curl` + `kill -9` walkthrough

In terminal 1, start the external worker:

```bash
npm run start:worker
# WORKER_LISTENING http://127.0.0.1:4010
```

In terminal 2, start the scheduler backed by a real SQLite file:

```bash
PORT=4000 DB_PATH=/tmp/gamma-demo.sqlite WORKER_URL=http://127.0.0.1:4010 BOOT_ID=boot-1 npm start
# LISTENING http://127.0.0.1:4000 bootId=boot-1 db=/tmp/gamma-demo.sqlite
```

In terminal 3, drive the lifecycle over HTTP (and optionally `kill -9` terminal 2 mid-flight while `holdRunReply: true` is enabled on `/config`, then restart terminal 2 with `BOOT_ID=boot-2` on the same `DB_PATH` to watch automatic `UncertainCrash -> probe_child -> WaitingApproval` recovery):

```bash
curl -s -X POST http://127.0.0.1:4000/tasks \
  -H 'content-type: application/json' \
  -d '{"taskId":"t1","childId":"c1"}'

curl -s http://127.0.0.1:4000/tasks/t1

curl -s -X POST http://127.0.0.1:4000/tasks/t1/approve \
  -H 'content-type: application/json' \
  -d '{"approver":"miguel","eventId":"apr-1"}'
```
