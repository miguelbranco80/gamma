# 2026-12-11 — Single-Source TLA+ Verification & Real `SIGKILL` Host Integration

Two vertical-slice milestones landed back-to-back, moving `gamma` from an isolated benchmark reducer to an end-to-end verified control plane wired into a real HTTP service:

1. **Single-source `contract` + TLA+ export + runtime SQLite trace validation ([`04-bench/exp1-scheduler/`](../04-bench/exp1-scheduler/README.md)):**
   - Added first-class `contract { invariant ... liveness ... assumes ... }` to the packaged [`gamma` CLI](../compiler/README.md) (`gamma tla`) emitting `TaskScheduler.{tla,cfg}` directly from the exact same parsed AST that emits TypeScript.
   - TLC checks the full finite state space (485 states / 136 distinct states, depth 7, `< 1 s`) with `CHECK_DEADLOCK TRUE`, `TypeOK`, two global safety invariants, and three temporal liveness (`~>`) properties.
   - Three planted bugs that **pass** `gamma check` (`T1` `Draining` livelock, `T2` approval bypass, `T3` stuck `WaitingApproval` timer) are all caught cleanly by TLC.
   - Instrumented `@gamma/runtime` (`SqliteGammaStore`) with an `onTrace` observer and verified 5 real SQLite execution histories against `TaskScheduler.tla` in TLC (`B_impl ⊆ B_spec`), while two divergent mutants (including a real `SqliteGammaStore` subclass dropping an outbox insert on `Cancel`) are rejected by TLC with `Deadlock reached`.

2. **Packaged workspace + isolated HTTP host integration ([`compiler/`](../compiler/README.md), [`runtime/`](../runtime/README.md), [`04-bench/exp1-scheduler/`](../04-bench/exp1-scheduler/README.md)):**
   - Extracted the Rust compiler into top-level `compiler/` (`@gamma/cli` exposing `gamma check|build|tla`) and the SQLite runner into top-level `runtime/` (`@gamma/runtime`), so `04-bench/exp1-scheduler/` is an isolated consumer with zero embedded compiler/runtime source.
   - Built a zero-dependency Node 24 TypeScript HTTP service (`src/server.ts`, `src/pump-loop.ts`, `src/host-adapter.ts`, `src/child-worker.ts`) wired to `scheduler.gamma` via `gamma build` + `@gamma/runtime`.
   - Verified 3 end-to-end HTTP tests (457 ms total), including a **real OS `SIGKILL` (`kill -9`)** on a spawned `server.ts` process after the remote worker executed the child job but before the HTTP reply returned: a second OS process booted on the same SQLite WAL file automatically reconciled via `UncertainCrash -> readonly probe_child -> Found -> WaitingApproval` with `runCount === 1` (zero duplicate execution).

### Real friction uncovered by integrating into a host app

Logged immediately in [`ISSUES.md`](../ISSUES.md):
- **Untyped host boundary:** `gamma build` emits state types and `MachineDefinition`, but not yet typed `ExternalAdapter` / caller-event interfaces, leaving `src/host-adapter.ts` to switch on string `claim.kind` and cast `claim.payload`.
- **Graceful shutdown vs. in-flight `execSend`:** Aborting an in-flight HTTP call during server shutdown must leave the SQLite outbox row `Dispatched` (for next-boot recovery) rather than committing a false `TimedOut` or calling `dispatch()` after closing SQLite.
- **Untyped store errors:** Duplicate `create()` and missing `instanceId` throw raw SQLite / generic `Error`s rather than typed conflict/not-found errors.
