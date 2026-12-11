# Open Issues & Compiler Gaps (`ISSUES.md`)

Running ledger of real gaps, missing language features, and compiler/runtime edge cases discovered while building and testing `γ`. Agents and humans add items here as soon as they surface and close them (with commit hash) once fixed.

---

## Compiler & Type System (`compiler/`)

- [ ] **No expression type-checker yet:** `gamma check` validates `linear` flow, field presence, `send`/`emit` arity, `migrate` totals, and state-scoped exhaustiveness, but does not yet type-check expressions (e.g., `"hi" + 1` or passing a `String` into a `Nat` field is currently caught by `tsc --noEmit` on generated TS rather than by `gamma check` itself).
- [x] **User-enum `match` exhaustiveness in `checker.rs`:** Enforced via `E0606` across both transition and expression `match` (tested by `G12`).
- [ ] **Typed event payload codegen (`as any`):** Generated TypeScript in `codegen_ts.rs` currently binds `on Event(x)` payloads via `event.payload as any` instead of emitting a closed discriminated `Event` union and narrowing `event.payload` cleanly.
- [ ] **Dynamic linear collections (`List<linear>` / `Map<K, linear>`) & consuming `for` loops:** Linearity propagates through `List`/`Map` types, but list/map/set literals (`[]`, `{}`), `.push()`/`.insert()`, and consuming `for x in list { ... }` loops are not parsed or flow-checked yet (blocks compiling Pi's `Writer` and multi-child `PayoutFlow`).
- [ ] **Full expression operators:** Only `+`, `==`, `!=`, `>=`, `<=` are implemented; still missing `-`, `*`, `/`, `<`, `>`, `&&`, `||`, `!`.
- [ ] **Pure `fn` helpers, multi-module `use`, and `sealed type` firewalls:** Single-file only; no user-defined pure helper functions, no cross-module imports, and no `E0503` enforcement for `sealed type` capability tokens.
- [ ] **Refinement types (`where`):** `type Amount = Int where self > 0` and boundary validation checks are not implemented yet.
- [ ] **Optional sugar (`group` / `parallel`):** Deferred until Experiment 2 (`PayoutFlow`) measures whether flat Bet 1 actually needs them.

## Verification & Backends

- [x] **Single-source TLA+ export (`contract` + `gamma tla` + TLC + SQLite trace validation `B_impl ⊆ B_spec`):** Completed (`compiler/src/codegen_tla.rs`, `04-bench/exp1-scheduler/tests/{verify-tla,trace-validate}.test.ts` — clean passes 0 deadlocks + safety + 3 liveness properties; mutants `T1`–`T3` and SQLite adapter divergence `TV1`–`TV2` caught by TLC).
- [ ] **Second backend (`--target rust`):** Deferred until TypeScript + TLA+ vertical slice and Experiment 2 complete.
- [ ] **Generated deterministic fault simulator:** Currently hand-authored in `tests/`; planned to derive automatically from typed `external` boundaries alongside an independent oracle.
- [ ] **Lean 4 operational semantics & soundness proof:** Future foundations/verification milestone (`01-foundations/`).

## Host Integration & Runtime (`runtime/`)

- [x] **Isolated host-app integration & workspace packaging (`compiler/`, `runtime/`, `04-bench/exp1-scheduler/`):** Compiler extracted to `@gamma/cli` (`gamma check|build|tla`), runtime extracted to `@gamma/runtime`, and `04-bench/exp1-scheduler/` isolated as a pure consumer (`src/{server,pump-loop,host-adapter,child-worker}.ts`, 3/3 integration tests incl. real OS `SIGKILL` recovery with zero duplicate execution).
- [ ] **No generated typed host-adapter / caller-event interfaces yet:** `gamma build` emits `MachineDefinition` and state types, but does not yet emit a typed `ExternalAdapter` interface (typed `execSend`/`execEmit` payloads + reply return unions) or typed caller event constructors — forcing `04-bench/exp1-scheduler/src/host-adapter.ts` to switch on string `claim.kind`, cast `claim.payload`, and construct untyped `{ tag, value }` replies, and `src/server.ts` to construct untyped `{ kind: "Approve", payload }` events.
- [ ] **Graceful shutdown coordination with in-flight `execSend`:** `runner.ts` unconditionally calls `dispatch()` after `await effects.execSend(claim)`; host apps currently have to thread an `AbortSignal` and throw a custom `ShutdownAbortError` so graceful shutdown leaves the outbox row `Dispatched` (for next-boot recovery) instead of committing a bogus `TimedOut` or calling `dispatch()` on a closed SQLite DB.
- [ ] **Untyped store errors on duplicate `create()` / missing `instanceId`:** `SqliteGammaStore.createInstance` throws a raw SQLite `UNIQUE` error and `dispatchEvent` throws a generic `Error`, forcing HTTP servers to pre-check `getState()` or string-match errors to return `409 Conflict` / `404 Not Found`.
- [ ] **Multi-worker concurrency & Postgres store adapter:** Current runner is single-file `node:sqlite` (`WAL`, `synchronous=FULL`); multi-process contention and Postgres `SELECT ... FOR UPDATE SKIP LOCKED` remain untested.
- [ ] **Typed `send` reply correlation for multi-send states:** `enter` auto-cancels prior-state attempts cleanly, and `cancel <id>` exists for mid-`stay` cancellation; once a single state multiplexes multiple concurrent sends (like `PayoutFlow`'s `Checking` or Pi `Writer`), verify in-flight tracking handles overlapping attempts of the same or different ops cleanly.
