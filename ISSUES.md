# Open Issues & Compiler Gaps (`ISSUES.md`)

Running ledger of real gaps, missing language features, and compiler/runtime edge cases discovered while building and testing `γ`. Agents and humans add items here as soon as they surface and close them (with commit hash) once fixed.

---

## Compiler & Type System (`compiler/`)

- [ ] **No expression type-checker yet:** `gamma check` validates `linear` flow, field presence, `send`/`emit` arity, `migrate` totals, and state-scoped exhaustiveness, but does not yet type-check expressions (e.g., `"hi" + 1` or passing a `String` into a `Nat` field is currently caught by `tsc --noEmit` on generated TS rather than by `gamma check` itself).
- [x] **User-enum `match` exhaustiveness in `checker.rs`:** Enforced via `E0606` across both transition and expression `match` (tested by `G12`).
- [x] **Typed event payload codegen (zero `as any`):** `gamma build` narrows `on Event(x)` and `on Ext.op::Reply(x)` payloads to exact TS types and narrows `match` scrutinees cleanly without `as any`.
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
- [x] **Generated typed host-adapter & caller-event client (`sqlc`-style `create<Machine>(opts)`):** `gamma build` now generates `<Machine>Externals`, per-send reply unions, closed `<Machine>Event` union, `<Machine>Client` with typed event methods (`create`, `approve`, `cancel`, `ping`, `get`, `start`, `close`), verified by boundary-drift tests `B1`/`B2` (`tests/boundary-drift.test.ts`).
- [x] **Built-in `wake()` pump loop & graceful shutdown coordination in `@gamma/runtime`:** `createManagedMachine` (`runtime/src/client.ts`) owns the background pump loop, combines per-send timeouts with shutdown abort into `SendContext.signal`, and leaves SQLite outbox rows `Dispatched` on `client.close()` (verified by `tests/boundary-drift.test.ts`).
- [x] **Typed store errors (`InstanceAlreadyExistsError`, `InstanceNotFoundError`):** Thrown atomically by `SqliteGammaStore` and exported from `@gamma/runtime`.
- [ ] **Multi-worker concurrency & Postgres store adapter:** Current runner is single-file `node:sqlite` (`WAL`, `synchronous=FULL`); multi-process contention and Postgres `SELECT ... FOR UPDATE SKIP LOCKED` remain untested.
- [ ] **Typed `send` reply correlation for multi-send states:** `enter` auto-cancels prior-state attempts cleanly, and `cancel <id>` exists for mid-`stay` cancellation; once a single state multiplexes multiple concurrent sends (like `PayoutFlow`'s `Checking` or Pi `Writer`), verify in-flight tracking handles overlapping attempts of the same or different ops cleanly.
