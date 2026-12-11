# 2026-12-11 — Single-Source TLA+ Verification & Real `SIGKILL` Host Integration

Two vertical-slice milestones landed back-to-back, moving `gamma` from an isolated benchmark reducer to an end-to-end verified control plane wired into a real HTTP service:

1. **Single-source `contract` + TLA+ export + runtime SQLite trace validation ([`04-bench/exp1-scheduler/`](../04-bench/exp1-scheduler/README.md)):**
   - Added first-class `contract { invariant ... liveness ... assumes ... }` to `gamma-bet1` and a TLA+ backend (`gamma-bet1 tla`) emitting `TaskScheduler.{tla,cfg}` directly from the exact same parsed AST that emits TypeScript.
   - TLC checks the full finite state space (485 states / 136 distinct states, depth 7, `< 1 s`) with `CHECK_DEADLOCK TRUE`, `TypeOK`, two global safety invariants, and three temporal liveness (`~>`) properties.
   - Three planted bugs that **pass** `gamma-bet1 check` (`T1` `Draining` livelock, `T2` approval bypass, `T3` stuck `WaitingApproval` timer) are all caught cleanly by TLC.
   - Instrumented `SqliteGammaStore` with an `onTrace` observer and verified 5 real SQLite execution histories against `TaskScheduler.tla` in TLC (`B_impl ⊆ B_spec`), while two divergent mutants (including a real `SqliteGammaStore` subclass dropping an outbox insert on `Cancel`) are rejected by TLC with `Deadlock reached`.

2. **Full host-application integration ([`04-bench/exp1-scheduler/app/`](../04-bench/exp1-scheduler/README.md)):**
   - Built a zero-dependency Node 24 TypeScript HTTP service (`app/server.ts`, `app/pump-loop.ts`, `app/host-adapter.ts`, `app/child-worker.ts`) wired directly to the single `gamma-bet1-flat/scheduler.gamma` control plane (no duplicate scheduler tree).
   - Verified 3 end-to-end HTTP tests (457 ms total), including a **real OS `SIGKILL` (`kill -9`)** on a spawned `server.ts` process after the remote worker executed the child job but before the HTTP reply returned: a second OS process booted on the same SQLite WAL file automatically reconciled via `UncertainCrash -> readonly probe_child -> Found -> WaitingApproval` with `runCount === 1` (zero duplicate execution).

### Real friction uncovered by integrating into a host app

Logged immediately in [`ISSUES.md`](../ISSUES.md):
- **Untyped host boundary:** `gamma-bet1 build` emits state types and `MachineDefinition`, but not yet typed `ExternalAdapter` / caller-event interfaces, leaving `host-adapter.ts` to switch on string `claim.kind` and cast `claim.payload`.
- **Graceful shutdown vs. in-flight `execSend`:** Aborting an in-flight HTTP call during server shutdown must leave the SQLite outbox row `Dispatched` (for next-boot recovery) rather than committing a false `TimedOut` or calling `dispatch()` after closing SQLite.
- **Untyped store errors:** Duplicate `create()` and missing `instanceId` throw raw SQLite / generic `Error`s rather than typed conflict/not-found errors.
