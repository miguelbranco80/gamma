# `runtime/` — `@gamma/runtime`

Transactional-outbox SQLite runtime (`node:sqlite`, `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=FULL`) for compiled `.gamma` machines (and TypeScript comparison baselines).

## Exports

Import directly from `"@gamma/runtime"`:

- **`createManagedMachine(machine, opts, handlers)`** — High-level runtime backing generated `create<Machine>(opts)` clients: owns the SQLite connection (or borrows an existing store), drives the built-in `wake()` background pump loop, combines per-send `.gamma` timeouts with graceful shutdown abort into `SendContext.signal`, and preserves `Dispatched` outbox rows across `close()`.
- **`SqliteGammaStore`** — Atomic persistence for `envelopes`, `consumed_events`, `outbox`, `timers`, and `deferred_inbox`, including `v1 -> v2` in-place upgrades, `(attemptId, claimGen)` reply retirement, conditional CAS recovery on abandoned readonly claims, exact-once `timerId` firing, FIFO deferred replay on `enter`, `listActiveInstanceIds()`, derived `deriveWake()`, typed `InstanceAlreadyExistsError` / `InstanceNotFoundError`, and optional `onTrace` observer for TLC trace validation (`B_impl ⊆ B_spec`).
- **`createRunner(machine, store, effects)`** — Lower-level runner decoupling synchronous durable acceptance (`create()`, `dispatch()`) from explicit `pump()` / `pumpUntilQuiescent()`, executing concurrently claimed outbox intents in parallel via `Promise.all` (useful for deterministic unit tests).
- **Core types & helpers** — `MachineDefinition`, `MachineClientOptions`, `MachineSnapshot`, `SendContext`, `DispatchOptions`, `StepResult`, `InboundEvent`, `OutboxClaim`, `RunnerEffects`, `SendReply`, `WakeStatus`, `Option<T>`, `NONE`, `some()`, `Result<T, E>`, `ok()`, `err()`, `InstanceAlreadyExistsError`, `InstanceNotFoundError`, `RefinementError`, `ShutdownAbortError`.

Zero external runtime dependencies; requires Node.js >= 24.
