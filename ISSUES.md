# Open Issues & Compiler Gaps (`ISSUES.md`)

Running ledger of real gaps, missing language features, and compiler/runtime edge cases discovered while building and testing `γ`. Agents and humans add items here as soon as they surface and close them (with commit hash) once fixed.

---

## Compiler & Type System (`compiler/`)

- [x] **Branch ownership (`8b54207`):** A bound but unused `Some(x)` in a pure expression could lose a handle. An `if` moving a handle on only one side could duplicate it later. Check both through the parser and checker, including nested branches and aliases.
- [x] **Missing linear payloads in `match` (`8b54207`):** Both transition and expression arms require a binding for linear payloads, including computed scrutinees.
- [ ] **TLA+ optional handle tracking:** The previous exporter cleared live slots just because a field disappeared. Verify the independent model regression in [branch ownership](journal/2026-12-12-branch-ownership.md).
- [ ] **Whole-protocol live migration compatibility (`vN -> vN+1`):** `migrate` currently validates only `states` variants, ignoring persisted timer names, in-flight outbox op/reply names, and buffered `deferred_inbox` events. Renaming `ApprovalExpired` → `ApprovalTimedOut` in `v3` passes `gamma check`, `tsc`, and TLC while permanently stranding existing `v2` rows in SQLite. Make the unit of versioning the entire suspended protocol (and add Tufts client-oriented DSU specs to `02-studies/`).
- [ ] **Linear obligation identity & value preservation across steps:** `linear` currently checks type/count, not *which* resource/request/amount an obligation authorizes — `cancel_child(task_id, task_id)` compiles and lets a wrong-child `Drained` close `r.child`, and `bank_payout(token, amount + 1)` compiles without matching `ApprovalToken`. Tie obligation identity directly to `send`/capabilities (opaque resource IDs, indexed/correlated handles, or runtime checks).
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

- [ ] **[BUG / Formal Soundness] Brittle TLA+ AST heuristics & SQLite divergence (`codegen_tla.rs`):**
  1. `expr_mentions_now(cond)` maps *both* `now >= p.safe_until` and inverted `now < p.safe_until` to byte-identical TLA+ (false pass!), while extracting `let expired = now >= p.safe_until` breaks `expr_mentions_now` and triggers a false TLC liveness failure.
  2. `PayoutFlow.tla` models `deferred` as a Set (`"Approve" \notin deferred`), whereas `SqliteGammaStore` uses a FIFO queue — TLC trace validation rejects a valid real SQLite run (invalid early `Approve` followed by valid early `Approve`).
  3. Replace ad-hoc AST heuristics with a small, explicit **IR + shared operational semantics** (declaring exact abstractions, fairness independent of handler syntax, and verification coverage).
- [ ] **Observable human-owned contracts (decoupled from internal state names):** `contract` currently references internal state tags (`in Checking ~> ...`), so an agent mutating both `Pass` branches to `Rejected` still passes TLC, while legitimate internal state refactors break the human contract. Express contracts over external inputs, outbound effects, terminal resolutions, value preservation (e.g. paid amount == approved amount, retry key stability, bounded retry count), and upgrade promise preservation.
- [ ] **Multi-release agent evolution benchmark & missing `exp2-payout` mutation coverage:**
  1. Close behavioral gaps in `exp2-payout`: resetting `attempts: 1` on retry and changing `p.key` on retry currently pass all 17 tests.
  2. Evolve `PayoutFlow` across 5 successive releases (`v1 -> v5`) with independent coding agents against a **strong branded TypeScript library** competitor (with opaque capabilities and persisted SQLite instances upgraded across releases) to measure entropy resistance and ordinary maintenance cost.
  3. Implement **Pi `Writer`** (dynamic homogeneous obligations, partial receipts, overlapping batches) before revisiting Bet 2 (`SyncFlow`), Rust backend, or distributed leases.
- [x] **Single-source TLA+ export (`contract` + `gamma tla` + TLC + SQLite trace validation `B_impl ⊆ B_spec`):** Initial prototype completed for `exp1-scheduler` (7/7 tests) and `exp2-payout` (`39ec1f3`, 6/6 tests); see open soundness items above before treating TLC output as authoritative across refactors.
- [ ] **Second backend (`--target rust`):** Deferred while TypeScript + TLA+ vertical slice and `parallel` / `List<linear>` design settle.
- [ ] **Generated deterministic fault simulator:** Currently hand-authored in `tests/`; planned to derive automatically from typed `external` boundaries alongside an independent oracle.
- [ ] **Lean 4 operational semantics & soundness proof:** Future foundations/verification milestone (`01-foundations/`).

## Host Integration & Runtime (`runtime/`)

- [x] **Isolated host-app integration & workspace packaging (`compiler/`, `runtime/`, `04-bench/exp1-scheduler/`, `04-bench/exp2-payout/`):** Compiler extracted to `@gamma/cli` (`gamma check|build|tla`), runtime extracted to `@gamma/runtime`, and isolated consumer packages verified in `exp1-scheduler` (43/43 tests incl. real OS `SIGKILL` recovery) and `exp2-payout` (17/17 tests).
- [x] **Generated typed host-adapter & caller-event client (`sqlc`-style `create<Machine>(opts)`):** `gamma build` generates `<Machine>Externals`, per-send reply unions, closed `<Machine>Event` union, `<Machine>Client` with typed event methods, and boundary `assert<Type>()` refinement guards (verified by `B1`/`B2` and `P3`).
- [x] **Built-in `wake()` pump loop, parallel outbox dispatch, & graceful shutdown in `@gamma/runtime`:** `createManagedMachine` (`runtime/src/client.ts`) owns the background pump loop, executes multiple claimed outbox commands concurrently (`Promise.all`, `edcade9`), combines per-send timeouts with shutdown abort into `SendContext.signal`, and preserves `Dispatched` outbox rows across `client.close()`.
- [x] **Typed store errors (`InstanceAlreadyExistsError`, `InstanceNotFoundError`, `RefinementError`):** Thrown atomically and exported from `@gamma/runtime`.
- [x] **Multi-send reply correlation (distinct ops in one state):** Verified in `exp2-payout` (`Checks.run_budget` + `Checks.run_compliance` running concurrently inside `Checking`, with fail-fast `enter Draining` cancelling still-dispatched sibling attempts and fencing late replies). Overlapping attempts of the *same* op in one state (needed for dynamic Pi `Writer` batches) remain open alongside `List<linear>`.
- [ ] **Multi-worker concurrency & Postgres store adapter:** Current runner is single-file `node:sqlite` (`WAL`, `synchronous=FULL`); multi-process contention and Postgres `SELECT ... FOR UPDATE SKIP LOCKED` remain untested.
