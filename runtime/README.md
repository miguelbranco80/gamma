# `runtime/` — `@gamma/runtime`

Transactional-outbox SQLite runtime (`node:sqlite`, `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=FULL`) for compiled `.gamma` machines (and TypeScript comparison baselines).

## Exports

Import directly from `"@gamma/runtime"`:

- **`SqliteGammaStore`** — Atomic persistence for `envelopes`, `consumed_events`, `outbox`, `timers`, and `deferred_inbox`, including `v1 -> v2` in-place upgrades, `(attemptId, claimGen)` reply retirement, conditional CAS recovery on abandoned readonly claims, exact-once `timerId` firing, FIFO deferred replay on `enter`, `listActiveInstanceIds()`, derived `deriveWake()`, and optional `onTrace` observer for TLC trace validation (`B_impl ⊆ B_spec`).
- **`createRunner(machine, store, effects)`** — Decouples synchronous durable acceptance (`create()`, `dispatch()`) from asynchronous external execution (`pump()`, `pumpUntilQuiescent()`), with fresh pre-send `safe_until` checking.
- **Core types & helpers** — `MachineDefinition`, `StepResult`, `InboundEvent`, `OutboxClaim`, `RunnerEffects`, `SendReply`, `WakeStatus`, `Option<T>`, `NONE`, `some()`.

Zero external runtime dependencies; requires Node.js >= 24.
