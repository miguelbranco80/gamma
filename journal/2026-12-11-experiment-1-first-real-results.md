# 2026-12-11 — Experiment 1 First Real Results (SQLite Runner + Flat Bet 1 Checker)

We stopped polishing markdown runner snippets and built the first real executable slice in [04-bench/exp1-scheduler/](../04-bench/exp1-scheduler/README.md):

1. **Shared transactional-outbox SQLite runner (`node:sqlite`, `WAL`, `synchronous=FULL`):** Incorporates every bug caught across all four design reviews — unified `create()`/`dispatch()` timer persistence, atomic `(attemptId, claimGen)` retirement, conditional CAS recovery on `(attemptId, claimGen)`, exact-once `timerId` firing, explicit `entered: boolean` driving FIFO `deferred_inbox` replay (even on same-state `enter`), fresh pre-send `safe_until` expiry, derived `wake()`, and decoupled durable acceptance (`create`/`dispatch`) vs. independent `pump()`.
2. **Two stacks compared fairly:** An idiomatic exhaustive TypeScript reducer (`strict: true`, `assertNever`, exhaustive `v1 → v2` migration) vs. a zero-crate Rust flat Bet 1 compiler (`gamma-bet1`) parsing our strict 5-rule grammar, checking `@linear` obligations + closed purity + exhaustive events + total migrations, and emitting readable TypeScript.

### What actually happened
- **20 / 20 tests pass**, including file-backed SQLite close/reopen restart with exact-once timer firing, concurrent recovery `claimGen` CAS race, paused-worker `safe_until` cutoff, same-state `enter` deferred replay, `v1 → v2` live upgrade with duplicate reply, 4/4 exact trace parity scenarios between TS and Gamma, and 8/8 planted adapter + checker mutants.
- **The deciding edit (`ForceCancel` stranding a live child):**
  - Strict `tsc --noEmit` on `ts-baseline` **exited `0`** — silently shipping the orphaned child.
  - `gamma-bet1 check` **exited `1`** in **~2 ms** (`E0204: linear obligation 'r.child' dropped without discharge before entering 'Cancelled'`), and also rejected a cheat calling `settle(r.child)` inside `on Cancel` (`E0207`).
- **Observed latencies (cold spawn + SSD SQLite `WAL`/`FULL`):**
  - `gamma-bet1 check`: **p50 = 1.99 ms** (vs. `tsc --noEmit` p50 = 64.93 ms; well under the `< 100 ms` NFR).
  - `gamma-bet1 build`: **p50 = 1.97 ms** (well under `< 200 ms`).
  - Durable acceptance: `create()` **p50 = 0.11 ms**, `dispatch()` **p50 = 0.05 ms**.

### What’s still open
- Our flat checker currently handles single `linear` child fields cleanly, not yet dynamic `List<T>` collections of linear types (needed for Pi `Writer` and dynamic multi-child schedulers).
- Next real tests: multi-child `PayoutFlow` upgrade torture test (Experiment 2), TLA+ export from the flat Bet 1 IR (closing the single-source formal-verification gap), and checking whether linear collections stay ergonomic without ugly ceremony.

### Same-day type-system & grammar alignment (28 / 28 tests)
- Replaced field-level `@linear` annotations with type-level **`linear type Name { ... }`** (zero `@` annotations in the lexer; linearity automatically propagates to enclosing records, enums, `Option<T>`, `List<T>`, and `Map<K, V>`, and is forbidden in `Set<T>`, `Map` keys, and `terminal` states).
- Locked **built-in parameterized containers only** (`Option<T>`, `List<T>`, `Map<K, V>`, `Set<T>`) with **no user-defined generics** and **no `null`** (`E0107`).
- Fixed the spec/codegen `Option<T>` drift (`T | undefined` vs. `T | null`) by adopting uniform tagged `{ tag: "None" } | { tag: "Some", value: T }` everywhere in TS/JSON (matching Rust `Option<T>` and surviving `List<Option<T>>` / `Option<Option<T>>` JSON round-trips cleanly), added expression-level `match`, and extended `migrate v1 -> v2` checking to enforce purity, zero `null`, and linear obligation preservation.
- De-busied and aligned the entire Bet 1/Bet 2 grammar with zero inconsistencies: immutable instance fields on `machine Name(params...)` (persisted once in `envelopes.context_json`, forbidden from being `linear` via `E0206`), inline struct variants (`Draining { child: ChildHandle, target: DrainTarget }`) cutting `scheduler.gamma` from 12 types down to 2, `enter` auto-cancelling prior-state outbox attempts alongside timers, postfix `Done(...) closes ChildHandle` + bare `close r.child`, grouped reply patterns (`Ext.op::{A | B}`), top-level `states vN` vs. `state Name(x)`, built-in deterministic `now: Instant`, strict `send`/`emit` parameter checking (`E0312`), and state-scoped timer & in-flight `send`-reply exhaustiveness.
