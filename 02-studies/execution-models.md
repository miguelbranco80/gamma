# Control-Flow & Execution Models for Durable, Verifiable Systems

> **Scope:** Descriptive reference comparing seven distinct ways programming languages and formal-methods ecosystems express stateful, concurrent, and durable control flow. Code excerpts below are illustrative sketches synthesized from primary documentation and papers (not compiled locally).

---

## 1. The core design tension

A language for stateful, concurrent, and durable control planes has to serve **two very different shapes of code** while preserving three structural properties:

1. **Two workload shapes:**
   - **Sequential orchestrations** (approval workflows, multi-step sagas, agent loops): step 1, then step 2, with timeouts, retries, and parallel sub-tasks.
   - **Reactive event multiplexers** (group-commit writers, task schedulers, lease clients, consensus nodes): overlapping inputs, out-of-order network replies, and concurrent timers arriving in almost any state.
2. **Three structural pressures:**
   - **Cleanup & cancellation safety:** when a timeout, error, or cancel fires, every spawned child, timer, or in-flight obligation must unwind deterministically.
   - **Live version upgrades (`v1 → v2`):** suspended work persisted under `v1` must resume safely under `v2` without corrupting saved state or program counters.
   - **Verifiability & deterministic execution:** the execution semantics should map cleanly to a formal transition system (TLA+, Lean 4, model checkers) and run deterministically without a heavy VM or hidden scheduler races.

Different language traditions resolve this tension in seven distinct ways.

---

## 2. Comparative overview

These are qualitative judgments about the sketches below. The [evidence review](what-the-evidence-covers.md) separates measured results from properties that require additional runtime and proof assumptions. An explicit state can simplify inspection. Migrating pending work and establishing agreement with a model are separate tasks.

| # | Model | Key systems / lineage | Sequential workflows | Reactive multiplexers | Cancellation & cleanup | Live `v1 → v2` upgrades | Formal model correspondence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **A** | **Flat Event-Driven FSM** | Mealy/Moore machines, classic protocol code | Verbose (manual slot tracking) | Strong | Manual on every branch | Visible state schema, pending messages need separate handling | Direct control graph, data and runtime correspondence require checks |
| **B** | **Direct `await` + Named Checkpoints** | Rust `async` MIR lowering, Restate, DBOS, Temporal | Strong | Clumsy (`loop + select`) | Good with scoped `race`/`all` | Tricky (captured locals & hidden sub-PCs) | Medium (lowering gap) |
| **1** | **Hierarchical Statecharts + P / `gen_statem` / RSM** | Harel (1987), Erlang `gen_statem`, AWS **P**, Microsoft **RSM / P#**, XState | Good | **Strongest** | Shared exits, remote draining needs acknowledgments | Active regions and pending work must migrate | Flattening needs a defined event order and exit semantics |
| **2** | **Structured Synchronous Concurrency** | **Esterel** (Berry), **Céu** (Sant'Anna), Lustre | **Strongest** | Good | **Strongest** (lexical `par/or`, `watching`, `finalize`) | Hard (nested active PC trees) | Clean deterministic finite automaton |
| **3** | **Algebraic Effects + Delimited Continuations** | **Koka**, **OCaml 5**, **Unison**, Effekt, JS `djs` | **Strongest** (composable functions) | Weak | Handler-defined | Hardest (opaque closures or replay patching) | Hard (higher-order stacks unless defunctionalized) |
| **4** | **Choreographic Programming & MPST** | **Choral**, HasChor, Scribble, Honda et al. | Protocol-specific | Multi-node happy path | Weak under async crashes | Hard | Deadlock-free by construction (under reliable links) |
| **5** | **Guarded Actions / Relational Rules** | **TLA+**, **Quint**, Event-B, **Bloom** / Hydro | Poor | **Strongest** (consensus / dataflow) | Manual | Explicit (flat state variables) | Literal formal specification |

---

## 3. Baseline models (A and B)

### Baseline A — Flat Event-Driven State Machines (Mealy / Moore)

Every transition is a pure atomic function `(CurrentState, Event) → (NextState, Commands)`. Nothing blocks or suspends mid-function. All pending work (in-flight RPCs, running child tasks, timers) is represented explicitly as fields inside the state enum.

```text
state Checking { req, budget: Running(Child) | Done(Check), compliance: Running(Child) | Done(Check) }

on (Checking(s), ChildDone(slot, res)) =>
  record result
  if both Pass -> enter WaitingApproval
  if either Fail -> cancel outstanding work and wait for confirmation before Rejected
on (Checking(s), TimedOut) => drain outstanding work before Rejected
on (Checking(s), Cancel)   => drain outstanding work before Cancelled
```

- **What it buys.** The named state shows where processing resumes after commit. A migration can enumerate stored variants. A timer, pending command or deferred event may still refer to a name removed by the new program. A model of those variants may also omit the command arguments.
- **Where it hurts:** "Stack ripping" — sequential logic splinters into many small state variants, parallel joins require manual `Running | Done` cross-product bookkeeping, and shared transitions like `Cancel` must be duplicated across every active state.

### Baseline B — Direct-Style `await` with Compiler Lowering

Code is written sequentially with `await` (or `async`/generators). The compiler transforms each function into a state machine whose states correspond to suspension points and whose fields hold all local variables live across each `await` (as in Rust `async fn` MIR lowering or C# `async` state machines).

```text
flow PayoutFlow(req, amount):
  checks = await race(all(spawn(Budget, req), spawn(Compliance, req)), after(30s), signal(Cancel))
  token  = await until(24h) { Approve(who, sig) => ... | Cancel => return Cancelled }
  return await retry_with_reconcile(Bank.payout(token, amount, key))
```

- **What it buys:** Straight-line readability; local variables flow naturally across steps without copying fields into five state structs; scoped `race` / `all` primitives handle parallel cancellation cleanly.
- **Where it hurts:** Hidden state explosion across `v1 → v2` deploys — adding a local variable or moving an `await` silently changes the compiler-generated frame layout. Reactive event multiplexers (like a group-commit writer admitting new writes while an earlier batch is flushing) collapse into a single `loop { select { ... } }`, losing most of the direct-style benefit.

---

## 4. Five deeper alternatives

### 1. Hierarchical Statecharts + P / `gen_statem` Discipline

**Primary lineage:** David Harel (*Statecharts: A Visual Formalism for Complex Systems*, 1987), Erlang/OTP `gen_statem`, Microsoft/AWS **P** (Desai et al., PLDI 2013; used widely at AWS for distributed storage and control planes), SCXML / XState.

Hierarchical statecharts extend flat FSMs with **four targeted mechanisms** that eliminate boilerplate without hiding state behind a compiler-generated stack:

1. **Superstates (XOR hierarchy):** Related substates (`Checking`, `WaitingApproval`) sit inside an enclosing group (`Active`). Shared transitions (such as `on Cancel => Cancelled`) are written **once** on `Active` rather than duplicated in every leaf state.
2. **Entry and exit actions.** A specified exit order can centralize cleanup. A remote cancellation request can outlive the exit action. The example below assumes an additional runtime protocol that waits for confirmation.
3. **Orthogonal regions (AND-states):** Instead of manually building product states (`BudgetRunning_ComplianceDone`, `BudgetDone_ComplianceRunning`, …), a composite state contains independent parallel regions (`budget || compliance`) whose combined state is simply the typed product of the active region states.
4. **Explicit event discipline (`defer`, `ignore`, `state_timeout`) — P & `gen_statem`:**
   - **Responsiveness rule (P):** Every `(State, Event)` pair must be explicitly handled, `defer`red, or `ignore`d. An unexpected event arriving out of order is flagged as a bug rather than silently dropped.
   - **`defer` / `postpone`:** Keeps an early event in the queue and automatically re-delivers it upon entering the next state (e.g., an `Approve` message arriving slightly before `Checking` finishes). Model checkers pair `defer` with liveness checks so an event cannot be deferred forever.
   - **`ignore`:** Explicitly discards stale late events (e.g., an outdated ack after a timeout already fired).
   - **`state_timeout` (`gen_statem`):** A timer bound to a specific state that is **cancelled automatically** whenever the machine transitions to a different state.

```text
group Active {
  on Cancel => enter Cancelled

  state Checking parallel {
    budget:     Child(Budget, req)
    compliance: Child(Compliance, req)
  } after 30s => Rejected("checks_timed_out") {
    on all_ok        => enter WaitingApproval
    on any_fail(why) => enter Rejected(why)   // exit cancels & drains sibling automatically
  }

  state WaitingApproval after 24h => Rejected("expired") {
    defer EarlyPayoutHint
    on Approve(who, sig) => enter Paying(...)
  }
}
```

- **Strengths.** Shared handlers reduce duplicated transitions. Explicit parallel regions show which activities may be live together. Queue contents and in-flight effects still matter for recovery.
- **Limitations:** Still more explicit (and slightly longer) than straight-line code for long sequential pipelines with many intermediate local values.

---

### 2. Structured Synchronous Concurrency (`par/and`, `par/or`, `watching`)

**Primary lineage:** **Esterel** (Gérard Berry, 1980s–1990s), **Lustre** (Halbwachs et al.), **Céu** (Francisco Sant'Anna, *Structured Synchronous Reactive Programming*, 2013–present).

Born in hard real-time and embedded safety-critical systems (avionics, control loops, microcontrollers), synchronous reactive languages reject OS threads, locks, and preemptive schedulers. Execution proceeds in **discrete atomic reactions** to external events: a reaction runs to completion sequentially until every active trail hits an `await` or terminates.

Concurrency is **strictly lexically scoped** using three algebraic control operators:
- `par/and { A } with { B }`: run both trails in parallel until **both** complete.
- `par/or { A } with { B }`: run both trails in parallel; the instant **either** completes, deterministically abort the remaining trails and execute their `finalize` cleanup blocks.
- `watching Event { body }` (Esterel's `abort ... when Event`): run `body`, immediately unwinding `finalize` if `Event` fires during any reaction.

```text
watching Signal::Cancel => return Cancelled(req) {
  let (b, c) = par/or {
    par/and {
      await child(Budget, req)        // finalize: cancel & drain Budget if aborted
    } with {
      await child(Compliance, req)    // finalize: cancel & drain Compliance if aborted
    }
  } with {
    await 30s
    return Rejected(req, "checks_timed_out")
  }
  ...
}
```

- **Strengths:** Arguably the cleanest concurrency and cancellation ergonomics ever invented. Timeouts, racing, parallel fan-out, and guaranteed resource teardown are lexical properties of the syntax — zero manual linear slot-draining boilerplate — yet the compiler still flattens nested `par` trees into a **deterministic finite automaton (DFA)** with bounded reaction time and zero data races.
- **Limitations:** Because `par` blocks can nest arbitrarily, a suspended durable program holds a *tree* of active trail program counters rather than a single flat state tag. Upgrading a live suspended `v1` tree to `v2` code is subtle unless durable persistence is restricted to explicitly named, versioned checkpoints.

---

### 3. Algebraic Effects & Serializable Delimited Continuations

**Primary lineage:** Plotkin & Pretnar (*Handlers of Algebraic Effects*, 2009), **Koka** (Leijen), **OCaml 5** (Sivaramakrishnan et al.), **Unison**, **Effekt**, **Flix**, and JavaScript continuation runtimes such as `djs`.

An algebraic effect separates *requesting* an operation (`perform Sleep(24h)`, `perform Bank.payout(...)`) from *interpreting* it (an effect handler). When an operation executes, the runtime captures the rest of the computation up to the enclosing handler as a **delimited continuation** `resume` and passes it to the handler.

At a conceptual level, **durable execution is an effect handler that persists the continuation to durable storage** (or logs effect results to replay deterministically from the start).

```text
// Effect-polymorphic workflow code never mentions persistence directly
fn payout_flow(req, amount) with <Child, Timer, Signal, Bank> {
  let (b, c) = with_timeout(30s, || parallel(|| run(Budget, req), || run(Compliance, req)))
  let tok    = wait_approval(req, 24h)
  reconcile_payout(tok, amount, derive_key("payout", req))
}
// A durable handler intercepts <Child, Timer, Signal, Bank> and persists/replays them
```

- **Strengths:** True modular composability — ordinary helper functions (`with_timeout`, `wait_approval`, `reconcile_payout`) can suspend durably without forcing callers to flatten their state machines. Testing and fault simulation are just swapping the effect handler.
- **Limitations:**
  1. **Serialization & live upgrades (`v1 → v2`):** Live continuations contain closures and call-stack frames. Persisting them across code changes requires either immutable content-addressed code (Unison — old workflows stay pinned to old hashed ASTs indefinitely) or event-log replay with manual version branches (`GetVersion` / `Patched` in Temporal).
  2. **Verification complexity:** Arbitrary higher-order, multi-shot continuations do not produce small finite state spaces for model checkers. Formal verification usually requires restricting effects to **one-shot, statically defunctionalized** continuations — which converges back toward explicit state machines or Baseline B.

---

### 4. Choreographic Programming & Multiparty Session Types (MPST)

**Primary lineage:** Honda, Yoshida, Carbone (*Multiparty Asynchronous Session Types*, POPL 2008), **Scribble**, Fabrizio Montesi (*Introduction to Choreographies*), **Choral** (Giallorenzo, Montesi, Peressotti, TOPLAS 2024), **HasChor** (Shen et al., ICFP 2023).

Instead of writing separate event loops for each node (`Client`, `Store`, `Worker`) and checking afterward whether their message sequences match, choreographic programming describes the **entire multi-node protocol as a single global program**:

```text
// Global choreography across two roles: Client and Store
Client.renew(epoch)  -->  Store: RenewReq(epoch)
Store checks epoch:
  if valid   => Store --> Client: LeaseGranted(epoch + 1)
  if stale   => Store --> Client: StaleEpoch(current_epoch)
```

A compiler pass called **Endpoint Projection (EPP)** automatically slices this global program into separate local programs for `Client` and `Store` (in Choral, standard idiomatic Java libraries).

- **Strengths:** **Deadlock freedom and protocol fidelity by construction** — it is syntactically impossible for `Client` to send a message that `Store` is not ready to receive, or for both sides to block waiting on each other.
- **Limitations:** Classical choreographies and MPST assume reliable communication and fixed participants. Real distributed systems experience node crashes, message loss/duplication, asymmetric partitions, timeouts, and dynamic membership. Fault-tolerant / crash-aware choreographies remain an active research frontier, making choreographies better suited as **inter-service protocol contracts** than as a sole execution model for crash-recovery engines.

---

### 5. Guarded Actions & Relational Transition Rules

**Primary lineage:** **TLA+** (Leslie Lamport), **Quint** (Informal Systems), **Event-B** (Jean-Raymond Abrial), **Bloom / Dedalus / Hydro** (Alvaro, Hellerstein et al. — the **CALM theorem**: *Consistency As Logical Monotonicity*).

Instead of control flow (`if`, `loop`, `enter`), a system is defined purely as state variables (or relations/tables) plus unordered **guarded atomic actions**:

```text
// TLA+ / Quint style guarded actions
action BudgetFinished(res) =
  all { phase == Checking, budget == None, budget' = Some(res) }

action BothPassed =
  all { phase == Checking, budget == Some(Pass), compliance == Some(Pass),
        phase' = WaitingApproval }
```

In Bloom / Hydro, state transitions are expressed as **temporal Datalog rules** over sets. By the CALM theorem, any program expressible purely with monotonic relational rules is guaranteed to converge without distributed coordination (locks, consensus, or fencing); only *non-monotonic* points (negation, aggregation, deletion) require coordination barriers.

- **Strengths.** Guards describe allowed steps directly. An executable scheduler, its fairness assumptions and its external actions still require a separate correspondence argument.
- **Limitations:** Poor readability for sequential multi-step business workflows ("what happens next?" is scattered across unordered guards), and compiling nondeterministically enabled rules to deterministic production code requires an explicit scheduling policy.

---

## 5. Deep relationships between the models

These seven paradigms are not isolated islands; several compile cleanly into one another:

- **Hierarchy (1) → Flat FSM (A).** A finite set of control configurations can be enumerated after fixing event priority, region ordering and exit behavior. Unbounded data or queues may still make the system infinite. Any proposed translation needs to preserve the observations in question.
- **Synchronous `par/or` (2) → Flat DFA (A):** Esterel and Céu compile nested `par/and`, `par/or`, and `watching` blocks into a single deterministic finite automaton with run-to-completion reactions.
- **One-shot defunctionalized Effects (3) → Direct `await` (B) → Flat FSM (A):** Once delimited continuations are restricted to first-order, one-shot frames (defunctionalization / Reynolds 1972), algebraic effects lower into the exact same explicit-state machine representation.
- **Session Types / Choreographies (4) ↔ Statecharts (1):** The projection of a choreography onto one role *is* a local state machine whose legal sends/receives are typed by the session protocol.
- **CALM monotonicity (5) ↔ Effect typing:** Distinguishing monotonic pure/convergent updates from non-monotonic coordination points maps directly onto distinguishing local pure/idempotent effects from `Fenced` or `External` effects.

---

## 6. Primary references

- David Harel (1987), *Statecharts: A Visual Formalism for Complex Systems*, Science of Computer Programming 8(3).
- Ankush Desai, Vivek Gupta, Ethan Jackson, Shaz Qadeer, Sriram Rajamani, Damien Zufferey (2013), *P: Safe Asynchronous Event-Driven Programming*, PLDI 2013.
- Suvam Mukherjee et al. (2019), *Reliable State Machines: A Framework for Programming Reliable Cloud Services*, ECOOP 2019 (LIPIcs).
- Erlang/OTP Documentation, *`gen_statem` Behavior* (state functions, `state_enter`, `postpone`, `state_timeout`, `code_change`).
- Gérard Berry & Georges Gonthier (1992), *The Esterel Synchronous Programming Language: Design, Semantics, Implementation*, Science of Computer Programming.
- Francisco Sant'Anna et al. (2013–2017), *The Design and Implementation of the Synchronous Language Céu*, ACM TECS / MODULARITY.
- Gordon Plotkin & Matija Pretnar (2009), *Handlers of Algebraic Effects*, ESOP 2009; Daan Leijen (2017), *Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017.
- Saverio Giallorenzo, Fabrizio Montesi, Marco Peressotti (2024), *Choral: Object-Oriented Choreographic Programming*, ACM TOPLAS.
- Peter Alvaro, Neil Conway, Joseph M. Hellerstein, William R. Marczak (2011), *Consistency Analysis in Bloom: a CALM and Collected Approach*, CIDR 2011; Joseph M. Hellerstein & Peter Alvaro (2020), *Keeping CALM: When Distributed Consistency is Easy*, CACM.
