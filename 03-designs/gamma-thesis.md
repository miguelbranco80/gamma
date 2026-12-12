# The `γ` Thesis — A Stratified Verified-Machine Core for Long-Term Maintainability

> **Status:** Hypothesis v1 (10 December 2026) · **Pre-implementation design thesis.** Nothing in this document is compiled or machine-proved yet. Every claim below is stated as a falsifiable engineering hypothesis to be tested directly against real systems (`Pi Durable`, distributed fenced leases, rolling upgrades, and agent-driven evolution).

---

> **Follow-up, 12 December 2026.** [Evolution decisions](evolution-decisions.md) revisits the upgrade and contract hypotheses in light of workflow research and two local probes.

## 1. Diagnosis: Why software rots over time (especially with coding agents)

When coding agents make writing code cheap, software does not fail because individual functions are hard to write. It rots because **five semantic contracts are invisible to mainstream compilers and decoupled from each other**:

1. **Aliasing & state invariants** — who can mutate what, and what remains true across steps.
2. **Effect & failure physics** — which code is pure, which touches local durable storage, which triggers non-recoverable external actions, and which physical failures can happen (`TimedOut`, `UncertainCrash`, `Partition`, `TornWrite`, `StaleFence`).
3. **Lifecycle, fault containment & liveness obligations** — what work *must* be drained, cancelled, settled, or woken before a scope exits or a host sleeps, and what happens when an unexpected fault panics.
4. **Protocol & version evolution** — global safety and temporal liveness across actors/nodes, plus resuming suspended `v1` state and control points cleanly after deploying `v2`.
5. **Cross-module boundaries & human intent** — preventing an agent editing Module B from bypassing invariants owned by Module A, or silently weakening contracts to make checks pass (VerifyThisBench / Vero).

When those five contracts live in prose, comments, or hand-written async glue, entropy accumulates both in liveness gaps inside the core and at the driver/runtime seams — which is why Marc Brooker’s Part II postmortem surfaced 37 post-release issues spanning core liveness coverage gaps as well as timeouts, error mapping, and async cancellation at the boundary, and why all 8 of our `sloppy-pi-proofs` discrepancies lived across storage-failure attribution, async wrappers, and `wake()` liveness.

---

## 2. Core Thesis: A Stratified Verified-Machine Core (`γ`)

Rather than verifying arbitrary general-purpose code — or leaving a hand-written imperative async shell wrapping a pure core — separate a system cleanly into:

- **Host code** (Rust, TypeScript, etc. — UI, HTTP, drivers, third-party ecosystems), and
- **A small, strict, mathematically closed Control-Plane Core (`γ`)** built from **four mutually reinforcing pillars** compiled from a *single* source into executable code, formal models, and an automatic deterministic fault simulator.

### Pillar 1 — Value semantics, typed effect physics & versioned suspension points
- **Pure value semantics for ordinary data (no hidden aliasing):** Ordinary data (`int`, records, ADTs, collections) has pure immutable value semantics (compiled with in-place reuse / FBIP or small copies), making mutable-like state transitions isomorphic to pure math and frame conditions automatic.
- **Zero ambient authority & scoped capabilities:** No implicit clock, RNG, filesystem, network, or globals. Every external interaction requires an explicit, scoped capability (e.g., `FsWrite<WorkspaceDir>`, `Clock`, `ExternalApi<Scope>` — Austral / ETAS style).
- **Failure physics encoded in effect types:**
  - `Pure` — deterministic, freely replayable.
  - `Durable<S, V>` — versioned local atomic state. Every durable suspension point is an **explicit named, versioned state** (Unison / Pi Durable / Erlang `code_change` lesson), so changing from `V` to `V+1` requires a compiler-checked total migration `migrate : State@V -> State@(V+1)` covering *both* data schema and suspended control points.
  - `Timed<T, E>` — every remote/async effect requires an explicit deadline (`TimeoutMs > 0` via lightweight refinements) and returns `Ok(T) | Retryable(E) | Fatal(E) | TimedOut`. Writing an unbounded `await` or ignoring a failure branch is a compile error.
  - `External<Key, T>` — non-recoverable real-world side effect. The compiler refuses to allow it in a crashable/retryable path unless supplied with either (a) a deterministic `IdempotencyKey` derived strictly from durable state, or (b) an explicit `reconcile(UncertainCrash)` branch handling crash-after-call-before-commit.
  - `Fenced<Epoch, Op>` — distributed shared-state mutations require a monotonic fencing token checked against the store, surfacing partitions and stale leaders in the type system instead of pretending remote calls look local.
  - *Effect polymorphism* allows generic helpers to remain reusable across effect rows (Koka style).

### Pillar 2 — Linear obligations, derived liveness & fault-isolation domains
- **Strictly `linear` protocol obligations (not ordinary values):** Ordinary data stays ergonomic; **obligation types** are declared `linear type` (must be explicitly consumed or transferred once, never silently dropped, propagating automatically to enclosing records and collections — Austral / Idris 2 / Nulang `lineariso` lesson):
  - Spawning a foreground child yields a `linear type` handle (e.g. `ChildHandle`).
  - Starting an in-flight batch, holding a lock, or deferring recovery work creates a `linear type` obligation.
  - **Compiler law & durable draining:** No scope or parent task may enter a `terminal` state (`Done`, `Cancelled`, `Rejected`, `Idle`) while holding any unconsumed `linear` obligation along *any* path. When cancellation fires with live children, the machine must persist an explicit durable **`Draining`** state until every child acks settlement — never persisting terminal state before asynchronous drain completes.
- **Transactional outbox, `attempt_id` correlation & derived `wake()`:**
  - Outgoing remote/child command intents and monotonic `attempt_id`s are persisted **atomically in the same transaction** as the state transition (Reliable State Machines inbox/outbox lesson), and late replies are correlated by `attempt_id` so stale completions cannot settle newer attempts.
  - Host liveness (`wake()`) is **derived mechanically** from persisted state, due timers, and durable pending obligations (`runnable now | due later | blocked`) — making `wake()` / `resume()` drift structurally impossible.
- **Fault containment & supervision ("let it crash" — Erlang/OTP lesson):**
  - Static failure typing handles *expected* physical faults, not unexpected panics, OOMs, or poisoned adapters. Every concurrent actor/task executes inside an **isolated failure domain** with explicit supervision policies (`one_for_one`, `rest_for_one`, restart budgets, and escalation) so an unmodeled failure is contained rather than corrupting siblings or wedging the host.

### Pillar 3 — Single-source compilation to 3 artifacts + runtime trace validation (zero spec rot)
One `γ` source compiles from the *same* typed IR into three coupled artifacts:
1. **Executable host code (clean Rust or TypeScript) + generated thin host wiring:** Eliminates hand-written async glue loops (`SM1`–`SM4` shell bugs).
2. **Formal transition model (TLA+ / Veil / Lean 4):** Checks global safety *and* temporal liveness (`P ~> Q`) under explicit fairness assumptions, and checks unbounded invariants with mechanical anti-cheat audits (`#print axioms`, zero `assume`).
3. **Auto-generated deterministic adversary simulator + independent oracle + adapter mutants:** Derived directly from the typed effect boundaries — automatically injecting two-tier POSIX `fsync`/torn-write power loss, crash-between-commit-and-dispatch, `TimedOut`, `UncertainCrash`, duplicate/stale replies, cancellation at every effect yield, network partitions, stale epochs, and rolling `v1 → v2` upgrades. **Anti-blind-spot rule:** because production code and a generated simulator built from the same IR can agree on the same compiler bug, verification must also run **independently written behavioral trace expectations** against the real runner and apply **mutations to the host/DB adapter**, not only to `.gamma` sources.
4. **Runtime trace validation (closing the CompCert / MongoDB gap):** To avoid blindly trusting the code generator or the thin physical adapter (real SQLite, Linux `fsync`, TCP), integration runs emit lightweight observable event traces validated back against the emitted TLA+/Veil model (`B_impl ⊆ B_spec`).

### Pillar 4 — Sealed module firewalls, trace policies & human-owned contracts
- **Cross-module capability firewalls (OCaml `.mli` + Austral):** Modules expose **sealed opaque tokens** (e.g., `Approval.ApprovedToken` mintable *only* by `Approval` and required by `External.dispatch`) so an agent modifying Module B cannot silently bypass invariants owned by Module A.
- **Trace/protocol policies & explicit residual checks (ETAS + Session Types):** Supports multi-step action-trace rules (e.g., *"no `External.send` after `UntrustedRead` unless `HumanApprove` occurred in between"*, or dual request/response session obligations). When dynamic runtime inputs prevent full static proof, the compiler emits an **explicit audited runtime check (residual obligation)** rather than silently turning off verification.
- **Human-owned Contract vs. Agent-owned Body (VerifyThisBench + Brooker):**
  - **Contract (~50–100 lines, human-approved):** Caller promises (safety + liveness), explicit environmental assumption cards (`A1..An`), versioned state migration signatures, and curated **positive + negative behavioral scenarios**.
  - **Implementation body (agent-evolvable):** Agents can refactor or rewrite the body arbitrarily — maintainability holds because the small human contract is mechanically enforced across refactors, crashes, partitions, and upgrades.

---

## 3. Scope discipline: `γ0` (build first) vs. `γ1+` (defer until earned)

To avoid second-system bloat, start with the smallest core that can genuinely run against real benchmarks:

| Feature | `γ0` (First prototype) | `γ1+` (Only once `γ0` proves itself) |
| --- | --- | --- |
| **Data model** | Pure immutable ADTs/records + built-in `Option`/`List`/`Map`/`Set` (no `null`, no user generics) + simple refinements (`> 0`) | Advanced liquid refinements, FBIP optimization (user generics intentionally avoided unless benchmarks demand them) |
| **Effects** | Closed core set: `Pure`, `Durable<S, V>`, `Timed`, `External`, `Fenced` | User-defined row-polymorphic effects & nested handlers |
| **Linearity & lifetimes** | `linear type` obligation handles + derived `wake()` | Full multi-party session types |
| **Module security** | Sealed opaque tokens across modules + explicit capability parameters | Full ETAS temporal trace specs & automatic residual-check synthesis |
| **Upgrades & isolation** | Explicit named suspension states + total `migrate : S@v1 -> S@v2` + restart limits | Multi-node rolling-upgrade orchestration & rich OTP supervision trees |
| **Targets** | Clean TypeScript or Rust codegen + auto-simulator + TLA+/Lean model export | Dual Rust + TS backends, Veil refinement proofs, runtime trace-validation CI |

---

## 4. Non-functional & developer-experience requirements (NFRs)

A control-plane language fails in real engineering teams if its build loop feels sluggish, its generated code looks alien, or its setup requires hand-writing plumbing. These are hard engineering constraints for `γ`, not afterthoughts:

- **Instant edit-loop speed (`sqlc` class, zero JVM startup lag):**
  - `gamma check` (parse, types, refinements, `linear`, exhaustive events, `migrate`): **< 100 ms** on a typical 10-machine repo (imperceptible in save-hooks, LSP, and coding-agent loops).
  - `gamma build` (TypeScript or Rust codegen): **< 200 ms** (friendly to watch mode, `vite`, and Cargo `build.rs`).
  - `gamma test` (scenarios + deterministic fault simulator + mutation gate): **< 5 s** locally; heavier `gamma verify` (TLA+ / Lean 4) stays in PR/CI without slowing edit-save.
- **Zero-wrapper runtime & native boundary speed:**
  - Compiled `step()` is a plain TS/Rust `switch`/`match` (~nanoseconds, zero VM, zero `BigNumber`/`Seq` shims).
  - Durable machines pay only one SQLite/Postgres transaction per transition (~0.2–2 ms); in-memory protocol machines (`Writer`, `LeaseClient`) pay zero DB overhead.
- **Readable, breakpoint-friendly codegen:** Emitted TS/Rust looks hand-written with source-line comments so standard IDE breakpoints and stack traces work cleanly.
- **Drop-in store adapters:** Ship ready-made SQLite/Postgres outbox, timer, and `wake()` store adapters so integrating a machine takes ~5 lines rather than hand-rolling outbox SQL.
- **One-page grammar & ruthless scope boundary:** Entire surface grammar fits on one cheat-sheet page (so humans and coding agents nail it immediately); messy business logic (calendar dates, regexes, ORMs) stays in host TS/Rust.

---

## 5. Lineage check against [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md)

| System / Lineage | Concept incorporated in `γ` |
| --- | --- |
| **Erlang / BEAM / OTP** | Isolated failure domains, supervision & restart budgets, explicit `v1 → v2` state upgrades |
| **Rust (+ Verus / Aeneas / Flux)** | Aliasing-free local reasoning, erased compile-time invariants, lightweight refinements |
| **OCaml / OxCaml** | Sealed `.mli`-style module firewalls, swappable host functors, algebraic effects |
| **Lean 4 (+ Veil)** | Operational semantics & soundness proof of `γ0`, unbounded invariants, `#print axioms` anti-cheat |
| **Koka & Haskell** | Static effect tracking (zero ambient I/O/clocks), effect polymorphism, property-based fuzzing |
| **Unison** | Versioned, unambiguous identity of suspended states across deployments |
| **Austral & Idris 2** | Strict `linear` obligations (no silent drops) & zero-ambient capability security |
| **F\* / Dafny** | SMT-checked executable cores + clean separation from unverified host adapters |
| **TLA+ / Quint & P** | Global safety + temporal liveness (`P ~> Q`) + exhaustive `defer`/`ignore` + runtime trace validation (`B_impl ⊆ B_spec`) |
| **Reliable State Machines (RSM / P#)** | Atomic transactional state + durable inbox/outbox command intents, failure-transparency framing, systematic fault testing |
| **Temporal / Restate / Pi Durable** | Explicit state-machine durability, `External` idempotency/reconciliation, derived `wake()` liveness |
| **ETAS** | Scoped capabilities, typed action traces, policy rules & explicit audited residual checks |
| **Nulang & Pony** | Actor isolation + linear ownership (`lineariso`) + durable state without data races |
| **Ada/SPARK & CompCert/seL4** | Explicit compiler/adapter trust boundary + runtime trace validation |

---

## 6. Falsification criteria & direct stress tests

This thesis should be revised or rejected if any of four failure modes dominate in practice:
1. **Linearity ergonomics cliff:** `linear` obligations + cancellation/timeouts turn real schedulers or consensus code into unreadable ceremony.
2. **Irreducible adapter gap:** Even with generated host wiring, the remaining OS/DB/network adapter still harbors most real bugs.
3. **Proof wall (Vero):** Global inductive invariants over realistic data structures stall solver/proof automation beyond practical maintenance cost.
4. **Language/checker vs. RSM-style library verdict:** Reliable State Machines (ECOOP 2019) already demonstrates transactional state + inbox/outbox failure transparency + systematic testing as a framework. `γ`’s sharper falsifiable claim is whether **typed `linear` obligations, durable draining, derived `wake()`, and versioned `v1 → v2` recovery** catch additional real bugs during ordinary edits compared to a disciplined TypeScript/Rust library running on the exact same transactional-outbox SQLite runner. If both deliver comparable protection and maintenance cost, keep the runner as a library rather than inventing a language.

### Direct benchmarks to test `γ0` against
1. **First experiment — Pi Durable `wake()` regressions & `Writer` stale replies:** Run a handwritten typed TypeScript reducer and a minimal flat Bet 1 checker against the **same** transactional-outbox SQLite runner, independently authored trace expectations, held-out faults, and adapter mutants — checking whether Bet 1 makes known `wake()` (`S1`–`S3`), stale-reply, or `Writer` (`Bugs 1–4`, `SM1`–`SM4`) classes impossible or caught earlier without extra trusted glue.
2. **Cancel / Upgrade / Duplicate-Reply Torture Test (`PayoutFlow`):** Upgrade a suspended `v1` workflow to `v2` *after* one parallel child finishes, crash, then deliver the second child’s old reply twice around the original (non-reset!) deadline — verifying preservation of partial results, deadlines, deferred signals, durable `Draining`, and pending `attempt_id`s.
3. **Distributed Fenced Lease Client (Brooker Part I + Part II):** Run a multi-node fenced lease client through partition, clock-skew, timeout, and cancellation faults — testing core liveness coverage as well as boundary error/timeout handling.
