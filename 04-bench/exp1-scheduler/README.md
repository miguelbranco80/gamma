# Experiment 1 — Scheduler Compiler, TLA+ Verification, & Full HTTP App (`04-bench/exp1-scheduler/`)

## Question tested

On a realistic Pi `TaskScheduler` ownership/cancellation slice running over a **shared transactional-outbox SQLite runner** (`WAL` + `synchronous=FULL`), what does a minimal flat Bet 1 compiler + single-source TLA+ backend (`gamma-bet1`) actually catch beyond an idiomatic exhaustive TypeScript baseline (`strict: true`, `assertNever`, exhaustive `v1 → v2` migration) — and what does it look like wired into a real HTTP service surviving `kill -9`?

---

## Directory layout (single source of truth)

| Folder | What lives here |
| --- | --- |
| [`gamma-bet1-flat/`](gamma-bet1-flat/) | **The one `.gamma` source** ([`scheduler.gamma`](gamma-bet1-flat/scheduler.gamma)), zero-crate Rust compiler (`src/*.rs`), compiled TS ([`generated/task-scheduler.ts`](gamma-bet1-flat/generated/task-scheduler.ts)), and compiled TLA+ ([`generated/tla/TaskScheduler.tla`](gamma-bet1-flat/generated/tla/TaskScheduler.tla)). |
| [`runner/`](runner/) | Shared transactional-outbox `node:sqlite` runner (`types.ts`, `sqlite-store.ts`, `runner.ts`) used identically by `ts-baseline`, `gamma-bet1-flat`, and `app/`. |
| [`ts-baseline/`](ts-baseline/) | Fair handwritten exhaustive TypeScript baseline (`task-scheduler.ts`). |
| [`app/`](app/) | End-to-end Node 24 HTTP microservice wired directly to `gamma-bet1-flat/generated/task-scheduler.ts`: HTTP API (`server.ts`), `wake()`-driven background pump (`pump-loop.ts`), HTTP/logging adapter (`host-adapter.ts`), and external child worker (`child-worker.ts`). |
| [`tests/`](tests/) | Independent trace oracle (`oracle.ts`), SQLite runner tests (`runner.test.ts`), TS-vs-Gamma parity (`parity.test.ts`), 4 SQLite adapter + 12 checker/type mutants (`mutants.test.ts`), `ForceCancel` obligation edit (`obligation-edit.test.ts`), TLC safety/liveness + mutants (`verify-tla.test.ts`), SQLite runtime trace validation `B_impl ⊆ B_spec` (`trace-validate.test.ts`), HTTP + `SIGKILL` app integration (`app-integration.test.ts`), and latency benchmark (`bench.ts`). |

---

## Prerequisites

- **Node.js >= 24** (native `.ts` execution, `node:sqlite`, `node:http`, `node:test`)
- **Rust / Cargo** (`rustc >= 1.80`; verified on `rustc 1.93.1`)
- **JDK 17+** + `tla2tools.jar` at repo-root `tools/tla2tools.jar` (or set `TLC_JAR=/path/to/tla2tools.jar`) — only needed for `npm run verify:tla`

---

## How to run

All commands below run from `04-bench/exp1-scheduler/`:

```bash
cd 04-bench/exp1-scheduler
```

### 1. First-time setup & build

```bash
npm install               # installs dev-only typescript + @types/node (for tsc comparison)
npm run build:checker     # compiles Rust `gamma-bet1` release binary
npm run check:gamma       # statically checks scheduler.gamma (~1-2 ms)
npm run build:gamma       # compiles scheduler.gamma -> generated/task-scheduler.ts
npm run tla:gamma         # compiles scheduler.gamma -> generated/tla/TaskScheduler.{tla,cfg}
npm run check:ts          # strict tsc --noEmit across runner, baseline, generated TS, app, tests
```

### 2. Run all automated test suites (39 tests total)

```bash
npm test                  # 29/29: SQLite runner, parity, adapter & checker mutants, ForceCancel edit
npm run test:app          #  3/3: real HTTP lifecycle, mid-flight Cancel, and real OS `kill -9` restart
npm run verify:tla        #  7/7: TLC invariants/liveness + 3 TLC mutants + SQLite trace validation (B_impl <= B_spec)
npm run bench             # cold-spawn checker/codegen/tsc + SQLite WAL durable acceptance latencies
```

### 3. Run the live HTTP app & test `kill -9` recovery by hand

Open three terminals in `04-bench/exp1-scheduler/`:

**Terminal 1 — Start the external child worker (port `4010`):**
```bash
npm run start:worker
# WORKER_LISTENING http://127.0.0.1:4010
```

**Terminal 2 — Start the scheduler HTTP service (port `4000`, backed by SQLite WAL):**
```bash
PORT=4000 DB_PATH=/tmp/gamma-scheduler.sqlite WORKER_URL=http://127.0.0.1:4010 BOOT_ID=boot-1 npm run start:app
# LISTENING http://127.0.0.1:4000 bootId=boot-1 db=/tmp/gamma-scheduler.sqlite
```

**Terminal 3 — Normal happy path via `curl`:**
```bash
# Create a task (commits durably and returns 202 immediately; pump calls worker asynchronously)
curl -s -X POST http://127.0.0.1:4000/tasks \
  -H 'content-type: application/json' \
  -d '{"taskId":"t1","childId":"c1"}' | jq .

# Inspect persisted state (worker finishes -> WaitingApproval)
curl -s http://127.0.0.1:4000/tasks/t1 | jq .

# Approve task (idempotent via eventId -> Completed)
curl -s -X POST http://127.0.0.1:4000/tasks/t1/approve \
  -H 'content-type: application/json' \
  -d '{"approver":"miguel","eventId":"apr-1"}' | jq .
```

**Try a real mid-flight `kill -9` crash and automatic recovery:**
```bash
# 1. Tell the worker to execute `/run` immediately, then hold the HTTP reply open
curl -s -X POST http://127.0.0.1:4010/config \
  -H 'content-type: application/json' \
  -d '{"holdRunReply":true}' | jq .

# 2. Start a second task; verify the worker already ran it (`runCount: 1`) while scheduler is still Running
curl -s -X POST http://127.0.0.1:4000/tasks \
  -H 'content-type: application/json' \
  -d '{"taskId":"t2","childId":"c2"}' | jq .
curl -s http://127.0.0.1:4010/stats | jq .jobs.c2
curl -s http://127.0.0.1:4000/tasks/t2 | jq .state.tag   # "Running"

# 3. Hard-kill Terminal 2 (`kill -9 <pid>`), then restart it on the EXACT same DB_PATH with a new BOOT_ID:
#    PORT=4000 DB_PATH=/tmp/gamma-scheduler.sqlite WORKER_URL=http://127.0.0.1:4010 BOOT_ID=boot-2 npm run start:app

# 4. Observe automatic recovery (UncertainCrash -> readonly probe_child -> WaitingApproval) with ZERO re-execution:
curl -s http://127.0.0.1:4000/tasks/t2 | jq .            # state.tag = "WaitingApproval", result = "artifact:c2"
curl -s http://127.0.0.1:4010/stats | jq .jobs.c2        # runCount is STILL 1, probeCount >= 1
```

Clean up the demo DB file afterwards with `rm -f /tmp/gamma-scheduler.sqlite*`.

---

## Observed results (verified locally, 11 December 2026)

- **39 / 39 automated tests pass:**
  - `npm test` (**29/29**): `runner.test.ts` (6/6), `parity.test.ts` (4/4), `mutants.test.ts` (17/17), `obligation-edit.test.ts` (2/2).
  - `npm run verify:tla` (**7/7**): `verify-tla.test.ts` (4/4 — clean spec + 3 mutants passing `gamma-bet1 check` caught by TLC) and `trace-validate.test.ts` (3/3 — 5 real SQLite traces validated against `TaskScheduler.tla` + 2 divergent trace/adapter mutants rejected by TLC).
  - `npm run test:app` (**3/3**): HTTP happy path + early deferred `Approve` + `eventId` dedup; mid-flight `Cancel` -> durable `Draining` + late `/run` fencing; real OS `SIGKILL` (`kill -9`) across two Node processes on one SQLite WAL file recovering with `runCount === 1`.
- **Deciding edit (`ForceCancel` stranding a live child):**
  - Strict `tsc --noEmit` on `ts-baseline`: **exits `0`** (silently compiles the orphaned-child bug).
  - `gamma-bet1 check` on `scheduler.gamma`: **exits `1`** with `error[E0204]: linear obligation 'r.child' dropped without closing before entering 'Cancelled'`; cheating via `close r.child` inside `on Cancel` is rejected with `error[E0207]`.
- **Measured latencies (cold spawn + file-backed SQLite `WAL` / `synchronous=FULL`):**
  - `gamma-bet1 check`: **p50 = 2.60 ms, p95 = 3.27 ms** *(NFR < 100 ms)*
  - `gamma-bet1 build`: **p50 = 2.55 ms, p95 = 3.06 ms** *(NFR < 200 ms)*
  - `tsc --noEmit`: **p50 = 73.69 ms, p95 = 75.10 ms**
  - SQLite `create()` durable acceptance (`N=100`): **p50 = 0.13 ms, p95 = 0.49 ms**
  - SQLite `dispatch()` durable acceptance (`N=100`): **p50 = 0.07 ms, p95 = 0.12 ms**
