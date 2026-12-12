# Open Issues & Compiler Gaps (`ISSUES.md`)

Running ledger of real gaps, missing language features, and compiler/runtime edge cases discovered while building and testing `γ`. Agents and humans add items here as soon as they surface and close them (with commit hash) once fixed.

---

## Compiler & Type System (`compiler/`)

- [x] **Expression type-checker (`E0110`):** `gamma check` now type-checks expressions (operators, field types, function calls, `if` conditions, `match` arms, `Result<T, E>`, `Option<T>`, and `RecordWith`) directly before codegen (`edcade9`, tested by `P2` in `04-bench/exp2-payout/`).
- [x] **User-enum `match` exhaustiveness in `checker.rs`:** Enforced via `E0606` across both transition and expression `match` (tested by `G12`).
- [x] **Typed event payload codegen (zero `as any`):** `gamma build` narrows `on Event(x)` and `on Ext.op::Reply(x)` payloads to exact TS types and narrows `match` scrutinees cleanly without `as any`.
- [x] **Full expression operators:** Implemented `-`, `*`, `/`, `<`, `>`, `&&`, `||`, `!`, unary `-`, boolean literals, `if`/`else` expressions, and `Result<T, E>` (`Ok`/`Err`) (`edcade9`).
- [x] **Pure `fn` helpers, multi-module `use`, and `sealed type` firewalls (`E0503`):** Implemented recursive relative `use "./file.gamma"`, optional-`machine` pure library modules (`approval.gamma`), pure `fn` helpers, and cross-module `sealed type` capability enforcement (`E0503` + TS `unique symbol` brands) (`edcade9`, tested by `P1`).
- [x] **Refinement types (`where`, `E0109` + runtime `RefinementError`):** Implemented `type Alias = Base where pred` with static constant checking (`E0109`) and generated host-boundary `assert<Type>()` runtime checks rolling back SQLite on violation (`edcade9`, tested by `P3`).
- [ ] **Dynamic linear collections (`List<linear>` / `Map<K, linear>`) & consuming `for` loops:** Linearity propagates through `List`/`Map` types and `Option<linear>` / `Result<linear, E>` match destructuring now works (`edcade9`), but list/map/set literals (`[]`, `{}`), `.push()`/`.insert()`, and consuming `for x in list { ... }` loops are not parsed or flow-checked yet (blocks compiling Pi's `Writer`).
- [x] **Non-moving statement inspection (`if let`, `E0209`):** Added statement-level read-only `if let Tag(x) = expr { ... } [else { ... }]` that borrows linear handles for field reads (forbidding moves or `close` via `E0209`), eliminating the $O(2^N)$ `Cancel`/`CheckTimedOut` blowup in `exp2-payout` without hiding durable states (tested by `P6`).
- [ ] **Structured concurrency sugar (`parallel` / `group`) or Bet 2 frontend:** Intentionally postponed after borrowing `if let` removed the $O(2^N)$ blowup in `04-bench/exp2-payout/payout.gamma` (397 lines total; `Checking`/`Draining` down from 183 → 147 lines); revisit only if workflows with 3+ heterogeneous branches show remaining explicit `Pass`/`Fail`/`Drained` handlers justify hiding intermediate states during `migrate v1 -> v2`.

## Verification & Backends

- [x] **Single-source TLA+ export (`contract` + `gamma tla` + TLC + SQLite trace validation `B_impl ⊆ B_spec`):** Completed for both single-send (`exp1-scheduler`, 7/7 tests) and multi-send / `Option<linear>` machines (`exp2-payout`, `39ec1f3`, 6/6 tests: clean TLC 269/64 states + `PT1`–`PT3` mutants + 4 SQLite traces + adapter mutant `PTV1`).
- [ ] **Second backend (`--target rust`):** Deferred while TypeScript + TLA+ vertical slice and `parallel` / `List<linear>` design settle.
- [ ] **Generated deterministic fault simulator:** Currently hand-authored in `tests/`; planned to derive automatically from typed `external` boundaries alongside an independent oracle.
- [ ] **Lean 4 operational semantics & soundness proof:** Future foundations/verification milestone (`01-foundations/`).

## Host Integration & Runtime (`runtime/`)

- [x] **Isolated host-app integration & workspace packaging (`compiler/`, `runtime/`, `04-bench/exp1-scheduler/`, `04-bench/exp2-payout/`):** Compiler extracted to `@gamma/cli` (`gamma check|build|tla`), runtime extracted to `@gamma/runtime`, and isolated consumer packages verified in `exp1-scheduler` (43/43 tests incl. real OS `SIGKILL` recovery) and `exp2-payout` (16/16 tests).
- [x] **Generated typed host-adapter & caller-event client (`sqlc`-style `create<Machine>(opts)`):** `gamma build` generates `<Machine>Externals`, per-send reply unions, closed `<Machine>Event` union, `<Machine>Client` with typed event methods, and boundary `assert<Type>()` refinement guards (verified by `B1`/`B2` and `P3`).
- [x] **Built-in `wake()` pump loop, parallel outbox dispatch, & graceful shutdown in `@gamma/runtime`:** `createManagedMachine` (`runtime/src/client.ts`) owns the background pump loop, executes multiple claimed outbox commands concurrently (`Promise.all`, `edcade9`), combines per-send timeouts with shutdown abort into `SendContext.signal`, and preserves `Dispatched` outbox rows across `client.close()`.
- [x] **Typed store errors (`InstanceAlreadyExistsError`, `InstanceNotFoundError`, `RefinementError`):** Thrown atomically and exported from `@gamma/runtime`.
- [x] **Multi-send reply correlation (distinct ops in one state):** Verified in `exp2-payout` (`Checks.run_budget` + `Checks.run_compliance` running concurrently inside `Checking`, with fail-fast `enter Draining` cancelling still-dispatched sibling attempts and fencing late replies). Overlapping attempts of the *same* op in one state (needed for dynamic Pi `Writer` batches) remain open alongside `List<linear>`.
- [ ] **Multi-worker concurrency & Postgres store adapter:** Current runner is single-file `node:sqlite` (`WAL`, `synchronous=FULL`); multi-process contention and Postgres `SELECT ... FOR UPDATE SKIP LOCKED` remain untested.
