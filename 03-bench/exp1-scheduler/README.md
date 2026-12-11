# Experiment 1 — Transactional-Outbox SQLite Runner & Obligation Checker (`03-bench/exp1-scheduler/`)

## Question tested

On a realistic Pi `TaskScheduler` ownership/cancellation slice running over the **exact same transactional-outbox SQLite runner** (`WAL` + `synchronous=FULL`), what does a minimal flat Bet 1 static checker (`gamma-bet1`) actually catch beyond a strong, idiomatic exhaustive TypeScript baseline (`strict: true`, `assertNever`, exhaustive `v1 → v2` migration) — and at what edit-loop and runtime cost?

## What is here

- **`runner/`** (`types.ts`, `sqlite-store.ts`, `runner.ts`) — Real `node:sqlite` transactional-outbox runner implementing:
  - Unified `create()` / `dispatch()` durable persistence (`envelopes`, `consumed_events`, `outbox`, `timers`, `deferred_inbox`).
  - Atomic `(attemptId, claimGen)` retirement, conditional CAS recovery on `(attemptId, claimGen)`, exact-once `timerId` firing, explicit `entered` flag driving FIFO `deferred_inbox` replay (even on same-state `enter`), fresh pre-send `safe_until` cutoff, derived `wake()`, and decoupled `dispatch()` vs. `pump()`.
- **`ts-baseline/task-scheduler.ts`** — Idiomatic exhaustive TypeScript reducer (`assertNever`, exhaustive `migrateV1ToV2`).
- **`gamma-bet1-flat/`** — Zero-crate Rust compiler (`src/{ast,parser,checker,codegen_ts,codegen_tla,main}.rs`) implementing flat Bet 1’s 5-rule grammar (`machine Name(params...)` immutable instance context, inline struct / single / unit variants, `states vN` vs. `state Name(x)`, `enter` auto-cancelling prior-state outbox attempts + timers, bare `emit`/`send`/`cancel`/`close`, postfix `closes Type`, grouped `Ext.op::{A | B}`, built-in `now`, `contract`), `linear type` propagation (`E0204`–`E0208`), built-in tagged `Option<T>` (no `null`, no user generics), closed purity (`E0101`/`E0102`), `send` contracts & argument validation (`E0311`/`E0312`/`E0318`), total linear-preserving `migrate` (`E0401`/`E0402`), state-scoped & enum-match exhaustiveness (`E0602`/`E0605`/`E0606`/`E0607`), readable TypeScript codegen (`generated/task-scheduler.ts`), and single-source TLA+ codegen (`generated/tla/TaskScheduler.{tla,cfg}`).
- **`tests/`** — Independent trace oracle (`oracle.ts`), file-backed SQLite restart/concurrency/TOCTOU/upgrade tests (`runner.test.ts`), exact TS-vs-Gamma trace parity (`parity.test.ts`), 4 SQLite adapter mutants + 12 static checker/type-system checks (`mutants.test.ts`), the deciding `ForceCancel` obligation-dropping edit experiment (`obligation-edit.test.ts`), single-source TLC safety/liveness + mutant checks (`verify-tla.test.ts`), real SQLite runtime trace validation `B_impl ⊆ B_spec` (`trace-validate.test.ts`), and pinned latency benchmarks (`bench.ts`).

## Prerequisites

- **Node.js >= 24** (native `.ts` execution, `node:sqlite`, `node:test`)
- **Rust / Cargo** (`rustc >= 1.80`; verified with `rustc 1.93.1`)
- Dev dependencies installed once (`npm install` installs `typescript` + `@types/node` for real `tsc --noEmit` comparison)

## Exact commands to re-run

```bash
cd 03-bench/exp1-scheduler
npm install
npm run build:checker
npm run check:gamma
npm run build:gamma
npm run tla:gamma
npm run check:ts
npm test
npm run verify:tla
npm run bench
```

## Observed results (verified locally, 11 December 2026)

- **All 29 / 29 core tests + 7 / 7 TLC & trace-validation tests pass** (`runner.test.ts`: 6/6, `parity.test.ts`: 4/4 exact trace matches, `mutants.test.ts`: 17/17, `obligation-edit.test.ts`: 2/2, `verify-tla.test.ts`: 4/4 — clean + 3 mutants passing `gamma-bet1 check` caught by TLC, `trace-validate.test.ts`: 3/3 — 5 real SQLite scenarios validated against `TaskScheduler.tla` + 2 divergent trace/SQLite adapter mutants caught by TLC).
- **Deciding edit (`ForceCancel` stranding live child):**
  - Strict `tsc --noEmit` on `ts-baseline`: **exits `0`** (silently compiles the orphaned-child bug).
  - `gamma-bet1 check` on `scheduler.gamma`: **exits `1`** with `error[E0204]: linear obligation 'r.child' dropped without closing before entering 'Cancelled'`.
  - Attempting to cheat by calling `close r.child` inside `on Cancel` (or inside a reply declaring `closes OtherHandle`) is also rejected (`error[E0207]`).
  - Routing `ForceCancel` through durable `Draining` passes **both** `tsc` and `gamma-bet1 check`.
- **Measured latencies (cold process spawn + file-backed SQLite `journal_mode=WAL`, `synchronous=FULL`):**
  - `gamma-bet1 check`: **p50 = 2.60 ms, p95 = 3.27 ms** *(NFR < 100 ms)*
  - `gamma-bet1 build`: **p50 = 2.55 ms, p95 = 3.06 ms** *(NFR < 200 ms)*
  - `tsc --noEmit`: **p50 = 73.69 ms, p95 = 75.10 ms**
  - SQLite `create()` durable acceptance (`N=100`): **p50 = 0.13 ms, p95 = 0.49 ms**
  - SQLite `dispatch()` durable acceptance (`N=100`): **p50 = 0.07 ms, p95 = 0.12 ms**
  - `pump()` incl. in-memory stub send (`N=100`): **p50 = 0.35 ms, p95 = 0.66 ms**
