# Systems and Languages: A Map of Maintainability Mechanisms

> **Note:** This is our starting reference map for `gamma`. Code snippets below are **illustrative conceptual sketches** (not yet compiled or proved in this repo — runnable studies and verified artifacts live in dedicated subfolders under `02-studies/` and `04-bench/`).

When AI agents make writing code cheap, the hard engineering problem shifts from *producing features* to *preventing entropy over time*: aliasing bugs, hidden side effects, leaked tasks, broken upgrades, and silent contract drift.

Very different languages and runtime systems have spent decades solving different slices of this problem. Before designing anything new, we want to understand what each one actually buys you — and where it still leaks.

---

## Comparative overview

| Language / System | Category | Kind of entropy it fights | Core mechanism | What still leaks |
| --- | --- | --- | --- | --- |
| **Erlang / BEAM / OTP** | Runtime & language | Fault propagation, operational fragility, live upgrades | Share-nothing processes, links/monitors, supervision trees, `code_change/3`, preemptive scheduler | Almost no static typing; message-protocol & schema mismatches fail at runtime; no built-in durability across total node loss without external storage |
| **Rust (+ Verus / Aeneas / Flux)** | Systems language + verifiers | Aliasing, data races, memory & invariant drift | Ownership/borrowing, `Send`/`Sync`, erased SMT specs (Verus), functional extraction (Aeneas), refinement types (Flux) | Affine (droppable) futures make async cancellation & futurelock subtle; liveness & OS boundaries stay outside core proofs |
| **OCaml / OxCaml** | Functional/systems ML | Abstraction leakage, uncontrolled I/O, data races | Strict `.mli` module signatures & functors, algebraic data types, OCaml 5 algebraic effects, OxCaml locality/uniqueness modes | OCaml 5 effects are dynamically typed (unchecked in signatures today); heap continuations aren't trivially serializable for crash durability |
| **Lean 4 (+ Veil)** | Proof assistant & compiled language | Behavioral & contract drift across unbounded inputs | Dependent types, kernel-checked proofs (`#print axioms`), FBIP native C compilation, Veil TLA+-style state machines & refinement | Proof engineering overhead on large stateful code; global inductive invariants & liveness/async shells remain hard |
| **Koka** | Effect-typed functional language | Hidden side effects (I/O, clocks, randomness, exceptions) | Static row-polymorphic algebraic effects (`<exn, clock, fs>`) + Perceus zero-GC reference counting | Research ecosystem; durable serialization of continuations & distributed upgrades aren't standard batteries |
| **Unison** | Distributed functional language | Dependency hell, serialization & code-version drift | Content-addressed immutable ASTs (code identified by hash) + static abilities (algebraic effects) | Small ecosystem; paradigm shift away from standard file-based git workflows & existing tooling |
| **Austral / Idris 2** | Linear & quantitative type languages | Resource leaks, forgotten cleanup, unconsumed obligations | Strict **linear types** (values *must* be consumed once, never silently dropped); Idris 2 QTT unifies erased proofs (`0`) + linear resources (`1`) | Small ecosystems; ergonomic friction when combining linearity with everyday error handling & exceptions |
| **F\* / Low\* & Dafny** | Verification-aware compilers | Logic & boundary bugs inside verified cores | Auto-active SMT verification integrated with executable code; F\*/Low\* compiles to zero-GC C; Dafny compiles to JS/Go/C#/Java/Python | Extracted Dafny code carries runtime/BigInt shims; async/I/O shells around the verified core remain empirical |
| **TLA+ / Quint & P** | Protocol spec & model checkers | Concurrency deadlocks, subtle interleavings, design flaws | State-machine modeling, exhaustive bounded BFS, temporal liveness (`<>`), trace validation (`B_impl ⊆ B_spec`), P actor state machines | Standalone specs rot unless mechanically coupled to CI via trace validation or codegen; finite bounds without induction |
| **Temporal / Restate / Pi Durable** | Durable execution runtimes | Process crashes, retries, multi-day waits, lost progress | Deterministic replay (Temporal), journaled RPC/state (Restate), or explicit state-machine tasks + clean effect seams (Pi Durable) | Host language (TS/Go/Java) can't statically enforce replay rules, child lifetimes, idempotency obligations, or `wake()` liveness |
| **ETAS** | Effect-typed agent language | Unchecked agent tool calls, hidden nondeterminism, policy drift | Rust compiler + row-polymorphic effects + typed action-trace indices + compile-time `trace specs` & policy checks (formal soundness proofs) | Research prototype; focuses on typed traces & policy safety rather than full crash-safe distributed durability, upgrades, or host liveness |
| **Nulang** | Concurrent durable actor language | Aliasing races, effect chaos, actor crashes, ad-hoc persistence | Combines Erlang-style supervised actors, Pony reference capabilities (incl. `lineariso`), row-polymorphic algebraic effects (WasmFX), `nudb` persistence & ORCA GC | Young/ambitious runtime; does not yet provide machine-checked crash-replay soundness, Lean/SMT application invariant proofs, or static upgrade proofs |
| **Reliable State Machines (RSM / P#)** | Transactional durable actor framework | Crash-induced lost/duplicated messages, inconsistent persistent state | Transactional state commits coupled atomically with persistent **inbox/outbox** logs, formal **failure-transparency** proof, and systematic testing via **P#** | Failure transparency covers closed RSM-to-RSM messaging; does not statically enforce linear child-drain obligations, non-recoverable external API reconciliation, derived host `wake()` liveness, or compiler-checked `v1 → v2` migrations |

---

## 1. Erlang / BEAM / OTP — Maintainability by fault containment

**Why study it:** Most static-verification communities try to prove a program can *never* crash. Joe Armstrong’s Erlang took the opposite bet: in real distributed systems, hardware fails, networks partition, and bugs slip through — so maintainability comes from **strict fault isolation, explicit process lifetimes, and supervision trees**.

**What it gives you:**
- **Share-nothing isolation:** Every process has its own tiny heap and mailbox. A crashing worker cannot corrupt shared memory in another worker.
- **Explicit parent–child lifecycles:** `link`, `monitor`, and `supervisor` strategies (`one_for_one`, `rest_for_one`) make ownership and shutdown trees a first-class runtime structure — directly analogous to Pi Durable’s task ownership trees, except built into the VM itself.
- **Hot code upgrades (`code_change/3`):** OTP forces long-lived stateful processes to define explicit state-migration hooks when upgrading from `v1` to `v2` without dropping live connections.

```erlang
%% Illustrative OTP gen_server sketch: explicit state upgrade + monitored child
handle_call({approve, ReqId}, _From, State = #{pending := Pending}) ->
    {ok, Pid} = worker_sup:start_child(ReqId),
    Ref = erlang:monitor(process, Pid),
    {reply, ok, State#{pending => Pending#{Ref => ReqId}}}.

handle_info({'DOWN', Ref, process, _Pid, Reason}, State = #{pending := Pending}) ->
    {ReqId, Rest} = maps:take(Ref, Pending),
    %% Child death is always delivered explicitly — no silently orphaned work
    handle_child_exit(ReqId, Reason),
    {noreply, State#{pending => Rest}}.

code_change({down, _Vsn}, State, _Extra) -> {ok, State};
code_change(_OldVsn, #{version := 1, pending := P}, _Extra) ->
    {ok, #{version => 2, pending => P, audit_log => []}}.
```

**Where it still leaks:** Dynamic typing lets message shapes, state tuples, and protocol clauses drift silently across refactors until a rare branch runs in production (Elixir’s gradual typing and Gleam try to close this gap). And BEAM process heaps vanish on full machine power loss unless paired with durable storage.

**Start reading:** Joe Armstrong, [*Making reliable distributed systems in the presence of software errors*](https://erlang.org/download/armstrong_thesis_2003.pdf) (2003 PhD thesis) · [Erlang/OTP Design Principles](https://www.erlang.org/doc/system/design_principles.html).

---

## 2. Rust (+ Verus / Aeneas / Flux) — Maintainability by ownership & local reasoning

**Why study it:** For forty years, the hardest obstacle in both human maintenance and formal verification was **aliasing** — two pointers mutating the same memory from distant parts of a codebase. Rust’s borrow checker bans aliased mutation at compile time (`&T` shared immutable OR `&mut T` exclusive mutable). That doesn’t just prevent segfaults; it enables **local reasoning**, which is why modern verification tools (Verus, Aeneas, Flux) suddenly work on real, fast systems code.

**What it gives you:**
- **Zero-cost ownership & `Send`/`Sync`:** Cross-thread data races are compile errors.
- **Erased proofs in Verus:** Ghost contracts (`requires`, `ensures`, `invariant`) are checked by Z3 at compile time and **completely erased** from the compiled binary — bare-metal Rust speed with formal guarantees.
- **Functional extraction via Aeneas:** Because `&mut` guarantees uniqueness, Aeneas translates mutable Rust into pure functional Lean 4 without a heap model (Marc Brooker’s `lease-client` stack).

```rust
// Illustrative Verus sketch: contract lives with the code and erases at compile time
verus! {
fn approve_and_record(s: &mut TaskState, approved: bool)
    requires
        old(s).status == Status::WaitingApproval,
    ensures
        approved ==> s.status == Status::Approved,
        !approved ==> s.status == Status::Rejected,
        s.external_dispatched == old(s).external_dispatched, // frame condition
{
    s.status = if approved { Status::Approved } else { Status::Rejected };
}
}
```

**Where it still leaks:** Rust’s types are **affine** (values can be used *at most* once — meaning they can be silently dropped). In async Rust, dropping a `Future` cancels it immediately at any `.await`, leaving half-finished state or holding locks across tasks (*futurelock* — a major source of bugs in Marc Brooker’s Part II post-mortem). Proving liveness and cancellation safety remains hard.

**Start reading:** [The Rustonomicon](https://doc.rust-lang.org/nomicon/) · [Verus Guide](https://verus-lang.github.io/verus/guide/) · [Aeneas](https://aeneasverif.github.io/) · [Flux Refinement Types](https://flux-rs.github.io/flux/) · Rain Paharia, *Cancelling Async Rust*.

---

## 3. OCaml / OxCaml — Maintainability by module firewalls & effect handlers

**Why study it:** OCaml has quietly demonstrated for decades how a **real module system** prevents architectural rot in large codebases (Jane Street runs millions of lines of latency-critical trading infrastructure on it). With **OCaml 5** (native algebraic effect handlers) and **OxCaml** (Jane Street’s extensions adding Rust-like locality, uniqueness, and data-race-free modes), OCaml sits right at the intersection of clean abstraction, effects, and systems performance.

**What it gives you:**
- **Abstract types behind `.mli` signatures:** A module can expose an abstract token type (e.g. `type approved_tx`) whose *only* constructors enforce invariants — making it impossible for callers or coding agents anywhere else in the repo to forge an invalid state.
- **Functors (parameterized modules):** Swapping real I/O for a deterministic fault simulator is idiomatic and checked at the module-interface level.
- **Algebraic effect handlers (OCaml 5):** Delimited continuations (`Effect.Deep.match_with`) let you write direct-style code while the handler decides whether to run I/O, replay from a log, or inject crashes.
- **OxCaml modes:** Stack allocation (`local_`), unique ownership (`unique_`), and fearless concurrency (`portable`/`contended`) without sacrificing ML type inference.

```ocaml
(* Illustrative .mli firewall: callers cannot construct Approved without check_approval *)
module Approval : sig
  type pending
  type approved

  val create : task_id:string -> pending
  val approve : pending -> approver:string -> (approved, string) result
  val dispatch_external : approved -> unit  (* impossible to call on `pending`! *)
end
```

**Where it still leaks:** OCaml 5’s effect handlers are currently **dynamically checked** — an unhandled effect isn't caught in the type signature yet (unlike Koka), and serializing heap-allocated runtime continuations across crashes/deployments is nontrivial.

**Start reading:** [Real World OCaml](https://dev.realworldocaml.org/) · [OxCaml](https://oxcaml.org/) · [OCaml 5 Effects Manual](https://ocaml.org/manual/latest/effects.html).

---

## 4. Lean 4 (+ Veil) — Maintainability by kernel-checked contracts

**Why study it:** Lean 4 is both a serious **interactive theorem prover** (small trusted kernel; `#print axioms` mechanically catches cheating) and a surprisingly fast **compiled functional language** (Perceus-style reference counting with in-place reuse, compiling to native C). With **[Veil](https://veil.dev/)**, you can write TLA+-style distributed state machines *inside* Lean 4, model-check finite bounds, discharge invariants via SMT, and prove refinement down to an executable core in one tool.

**What it gives you:**
- **Unbounded mathematical certainty:** Structural induction over arbitrary tree depths, batch sizes, or execution lengths — not just bounded finite checks.
- **Mechanical anti-cheating:** `#print axioms my_theorem` guarantees only standard axioms (`propext`, `Classical.choice`, `Quot.sound`) were used — zero hidden `sorry` or `assume`.
- **Single home for math + executable models:** Ideal for formalizing a tiny language’s operational semantics and proving soundness (progress, preservation, replay equivalence).

```lean
-- Illustrative Lean 4 sketch: structural invariant over a tiny task state
inductive TaskStatus | waiting | completing | done | aborted deriving DecidableEq

structure Task where
  status : TaskStatus
  liveChildren : Nat

def Valid (t : Task) : Prop :=
  t.status = .done → t.liveChildren = 0

theorem finish_preserves_valid (t : Task) (h : t.liveChildren = 0) :
    Valid { t with status := .done } := by
  intro _
  exact h
```

**Where it still leaks:** As the **Vero** benchmark (Aug 2026) showed, global inductive reachability invariants and deep lemma chains remain hard even for frontier AI agents; proofs still only check the stated specification (the VerifyThisBench intent gap); and OS/async boundaries outside Lean remain assumed.

**Start reading:** [Functional Programming in Lean](https://lean-lang.org/functional_programming_in_lean/) · [Theorem Proving in Lean 4](https://lean-lang.org/theorem_proving_in_lean4/) · [Veil](https://veil.dev/).

---

## 5. Koka — Maintainability by static algebraic effects

**Why study it:** In TypeScript, Go, or Python, *any* function can secretly read `Date.now()`, call `Math.random()`, mutate a global map, or hit the network — silently breaking deterministic replay or tests. **Koka** makes every side effect part of the function’s static type via **row-polymorphic algebraic effects**, and compiles cleanly to GC-free C via **Perceus** reference counting.

**What it gives you:**
- **No hidden effects:** A pure function (`() -> int`) is *guaranteed* by the compiler not to touch clocks, files, randomness, or exceptions.
- **Composable deterministic simulation:** Swapping real storage/clock/fault handlers for deterministic test handlers is a first-class language operation.

```koka
// Illustrative Koka sketch: effects are explicit in the type signature
effect durable
  ctl wait-approval(id : string) : bool
  fun now() : int

// Compiler guarantees this workflow cannot do ambient FS/network I/O — only `durable` effects
fun approval-flow(id : string) : <durable> string
  val started = now()
  if wait-approval(id) then "approved@" ++ started.show
  else "rejected"
```

**Where it still leaks:** Small research ecosystem; production durability (serializing suspended continuations across process restarts and code versions) isn't built in out of the box.

**Start reading:** [Koka Language](https://koka-lang.github.io/) · Daan Leijen, *Type Directed Compilation of Row-Typed Algebraic Effects* (POPL 2017) · *Perceus: Garbage Free Reference Counting with Reuse* (PLDI 2021).

---

## 6. Unison — Maintainability by content-addressed immutable code

**Why study it:** One of the nastiest unsolved problems in durable systems is **code versioning**: a workflow suspends on `v1`, and days later resumes after `v2` is deployed. **Unison** addresses code identity at the root by storing definitions in a database keyed by the **cryptographic hash of their AST**, rather than mutable text files, alongside static algebraic effects ("abilities").

**What it gives you:**
- **Zero dependency conflicts or silent ABI drift:** Updating a helper creates a new hash; existing suspended code keeps referring unambiguously to the exact AST hash it was captured with.
- **Serializable closures & distributed migration:** Because terms and types are immutable and content-addressed, shipping a suspended computation across machines or saving it to disk avoids fragile symbol/pointer resolution.

```text
-- Illustrative Unison ability sketch: abilities track effects; definitions live by AST hash
ability Durable where
  checkpoint : Text -> ()
  awaitSignal : Text -> Boolean

runFlow : Text -> {Durable} Text
runFlow id =
  Durable.checkpoint "waiting"
  if Durable.awaitSignal id then "done" else "cancelled"
```

**Where it still leaks:** Stepping outside standard file-based git workflows creates significant tooling and team-adoption friction; static schema-migration checks between `v1` and `v2` domain data still require explicit design.

**Start reading:** [Unison at a Glance](https://www.unison-lang.org/docs/at-a-glance/).

---

## 7. Austral & Idris 2 — Maintainability by strict linear types

**Why study them:** Rust’s *affine* types prevent use-after-free, but allow you to **forget** to finish something (dropping a future, abandoning an in-flight flag, ignoring a child task handle). **Linear types** enforce *exact-once* consumption: if a function returns a linear handle (`ChildHandle` or `UnsettledReceipt`), your code **will not compile** until you explicitly await, cancel, or settle it.

- **[Austral](https://austral-lang.org/):** Minimalist systems language built around strict linear types, capability-based security (no ambient I/O), and a small ~100-page auditable spec.
- **[Idris 2](https://www.idris-lang.org/):** Uses **Quantitative Type Theory (QTT)** to annotate every binder with usage multiplicity: `0` (erased compile-time proof), `1` (strictly linear resource), or unrestricted — unifying proofs and resource protocols in one type system.

```text
-- Illustrative linear-handle intuition (Austral / Idris 2 style):
-- `child` has multiplicity 1 — returning from parent without calling `join` or `cancel`
-- is a compile-time error!
runParent : () -> ()
runParent () =
  let (1 child) = spawnChild work in
  let res = joinChild child in        -- consumes `child` linearly
  finishParent res
```

**Where it still leaks:** Ergonomics around exceptions/early returns and small production ecosystems — strict linearity forces explicit cleanup along *every* control-flow path (which is both its superpower and its friction).

**Start reading:** [Austral Specification](https://austral-lang.org/spec/spec.html) · Edwin Brady, *Idris 2: Quantitative Type Theory in Practice* (ECOOP 2021).

---

## 8. F\* / Low\* & Dafny — Verification-aware compilers

**Why study them:** Both integrate formal contracts directly into an executable language backed by SMT automation (Z3):
- **Dafny:** Fast auto-active verification loop that pairs unusually well with coding agents (in `sloppy-pi-proofs` Experiment 02, `WriterCore.dfy` verified 34 obligations for unbounded `N >= 1` in ~2.7s and caught a synthetic contract break in 2.88s). Compiles to JS, Go, C#, Java, and Python.
- **F\* / Low\* (KaRaMeL):** Effect-indexed dependent types with a low-level subset compiling to **zero-allocation, hand-written-speed C** shipped in Firefox, Windows, Signal, and CPython (HACL\*, EverParse).

**Where they still leak:** Compiled Dafny JS relies on runtime/BigInt shims, and neither removes the need to test the unverified async/I/O shell wrapping the verified core (as our 4/4 `shell-mutants` in `sloppy-pi-proofs` demonstrated).

**Start reading:** [Dafny Reference](https://dafny.org/dafny/DafnyRef/DafnyRef) · [Proof-Oriented Programming in F\*](https://fstar-lang.org/tutorial/).

---

## 9. TLA+ / Quint & P — Protocol modeling and conformance

**Why study them:** Before code exists — or when auditing complex concurrent state machines — protocol model checkers explore every reachable interleaving, crash, and retry, checking **both safety and temporal liveness (`<>`)**:
- **TLA+ / TLC:** Gold standard for concise mathematical protocol specs and temporal liveness; supports **trace validation** (checking real runtime event logs against the spec).
- **Quint:** TLA+ semantics in clean TypeScript-like syntax, with emerging TS conformance bridges (`@firfi/quint-connect`).
- **P:** Microsoft/AWS asynchronous state-machine language used in production on S3 and EBS to model-check and test distributed services.

```tla
\* Illustrative TLA+ liveness check: every admitted task eventually settles
Prop_EventuallySettled ==
    \A t \in Tasks : (status[t] = "completing") ~> (status[t] \in {"done", "aborted"})
```

**Where they still leak:** Standalone `.tla` files rot quickly if not wired into CI via trace validation or model-based test generation — and TLC explores finite bounds unless paired with inductive proofs (TLAPS or Veil/Lean).

**Start reading:** Leslie Lamport, [*Specifying Systems*](https://lamport.azurewebsites.net/tla/book.html) · A. Jesse Jiryu Davis, [*Conformance Checking at MongoDB*](https://www.mongodb.com/company/blog/engineering/conformance-checking-at-mongodb-testing-our-code-matches-our-tla-specs) · [Quint](https://quint-lang.org/) · [P Language](https://p-org.github.io/P/).

---

## 10. Durable execution runtimes — Temporal, Restate & Pi Durable

**Why study them:** These aren't programming languages — they are **production runtimes** solving durability inside mainstream languages (TypeScript, Go, Java, Python), and they expose the exact real-world pain points any verification-oriented language would have to beat:

- **Temporal / AWS Durable Functions:** Rely on **deterministic replay** of an event history. Ergonomic to write ("looks like normal async code"), yet fragile against accidental nondeterminism (clocks, random IDs, map iteration order) and code-upgrade history divergence (`patched()`).
- **Restate:** Journaled durable execution around RPC/virtual objects — cleaner service boundaries, still bound by host-language effect discipline.
- **Pi Durable (`@earendil-works/pi-durable`):** Explicit state-machine `TaskDefinition` records + atomic storage commits + parent–child ownership trees + clean injected effect seams (`WriterHost`, `FileSystem`) on a single-threaded event loop. Avoids whole-stack replay hazards, yet TypeScript still cannot statically enforce child lifetimes, forbid non-idempotent side effects, or prevent `wake()` vs. `resume()` liveness drift.

```ts
// Illustrative contrast: why mainstream TS/Go replay code hides hazards from the compiler
async function temporalStyleWorkflow(id: string) {
  const ts = Date.now();         // BUG in replay! Host compiler allows it silently.
  await waitForApproval(id);
  await chargeCreditCard(id);    // Crash after API call, before journal commit = duplicate hazard!
}
```

**Start reading:** Burckhardt et al., [*Durable Functions: Semantics for Stateful Serverless*](https://www.microsoft.com/en-us/research/publication/durable-functions-semantics-for-stateful-serverless/) (OOPSLA 2021) · [Pi Durable spec](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md) · [`sloppy-pi-proofs`](https://github.com/miguelbranco80/sloppy-pi-proofs).

---

## 11. ETAS — Effect-typed agent language with static policy & trace specs

**Why study it:** Directly relevant prior art sitting right at the intersection of **effect systems**, **agent security**, and **formal soundness**. Built in Rust ([`etas-project/etas`](https://github.com/etas-project/etas)), ETAS treats LLM inference, tool calls, region-scoped resources, approvals, and execution traces as first-class semantic elements rather than library callbacks.

**What it gives you:**
- **Dual behavioral indices:** Every computation is statically typed with both an *escaping effect row* (what external/agentic effects can happen) and a *persistent abstraction of its typed action trace*.
- **Compile-time policy & trace specs:** Supports `type specs`, `callable specs`, and `trace specs` enforcing allow/deny and temporal constraints statically — emitting explicit *residual obligations* only when dynamic resources prevent full static proof.
- **Formal core calculus:** Proves preservation, progress, type/effect soundness, handler trace-transparency, and policy safety, while distinguishing *requested*, *handled*, *denied*, and *committed* events in dynamic traces.

```text
// Illustrative ETAS-style flow: region-scoped FS write + explicit effect row
effect AskArchitect {
    action clarify(question: string) -> string;
}

public flow implement<R ~ Region>(var self, task: string, path: WorkspacePath<R>) -> string
    ![AskArchitect.clarify, Fs.write<R>, Error<std.fs.IOError>] {
    let design = perform AskArchitect.clarify(task);
    ...
}
```

**Where it still leaks:** Experimental research prototype; its focus is typed traces, handler transparency, and agent policy enforcement rather than full crash-safe distributed durability, `v1 → v2` schema upgrades across restarts, or machine-checked storage/host-liveness recovery.

**Start reading:** [*ETAS: An Effect-Typed Language for Agent Systems*](https://arxiv.org/abs/2607.17780) (arXiv:2607.17780) · [`github.com/etas-project`](https://github.com/etas-project).

---

## 12. Nulang — Actors + Pony reference capabilities + algebraic effects + durable state

**Why study it:** Directly relevant prior art that already attempts to synthesize **four** of the mechanisms in this document inside one Rust-built language and runtime ([`nulang.org`](https://nulang.org/), [`nulang-org/nulang`](https://github.com/nulang-org/nulang)). Reading Nulang closely is essential so we see what happens when you actually fuse actors, linear capabilities, algebraic effects, and persistence in one system.

**What it gives you:**
- **Erlang-style actors & supervision:** Isolated state and fault-tolerant supervision trees without forcing ordinary local code into actor ceremony.
- **Pony-style reference capabilities (`iso`, `trn`, `ref`, `val`, `box`, `tag`, `lineariso`):** Static data-race freedom plus linear isolated ownership (`lineariso`) across concurrent actor boundaries, paired with ORCA concurrent GC.
- **Row-polymorphic algebraic effects:** Clean effect tracking, with an experimental **WasmFX** stack-switching backend for suspending effects, plus a bytecode VM / Cranelift JIT.
- **Built-in durable persistence (`nudb`):** Treats persistent actor state as a first-class runtime concept.

**Where it still leaks:** Ambitious, early-stage full-stack language/runtime — does not yet establish formal machine-checked crash-replay soundness, static separation of idempotent vs. non-recoverable external side effects, schema-upgrade proofs, or Lean/Verus-grade application-invariant verification.

**Start reading:** [Nulang](https://nulang.org/) · [`github.com/nulang-org/nulang`](https://github.com/nulang-org/nulang).

---

## 13. Reliable State Machines (RSM / P#) — Transactional inbox/outbox + failure transparency

**Why study it:** One of the closest direct comparators to any transactional durable state-machine framework. Developed at Microsoft Research (ECOOP 2019), **Reliable State Machines (RSM)** pairs actor-style state machines with atomic persistence of incoming and outgoing messages so crash-recovery semantics are proved once at the framework level rather than re-invented per application.

**What it gives you:**
- **Transactional state + inbox/outbox:** Each transition atomically commits the machine’s next state together with durable inbox consumption and durable **outbox** message intents — eliminating the classic crash window where a state change commits in the database while outgoing commands sit only in memory.
- **Formal failure-transparency proof:** Under the paper’s noninterference condition, observable executions with failures refine the failure-free semantics. Volatile state must not influence persistent results.
- **Systematic testing via P#:** Integrates with Microsoft’s P# systematic concurrency/interleaving tester to explore crash and message-reordering schedules deterministically.

```text
// Conceptual RSM transition cycle (atomic transaction)
BEGIN TX
  dequeue event E from durable Inbox (idempotent by msg_id)
  (nextState, outMsgs) = step(currentState, E)
  persist nextState
  append outMsgs (with stable msg_ids) to durable Outbox
COMMIT TX
// Separate delivery worker drains Outbox to target Inboxes with retries & deduplication
```

**Where it still leaks:** Failure transparency holds *inside* the closed RSM-to-RSM universe; calls to external non-transactional APIs (banks, third-party HTTP services) still require explicit reconciliation semantics. RSM also leaves linear obligation discharge (such as durable draining of cancelled children), compiler-derived host `wake()` liveness, and typed `v1 → v2` live schema/in-flight-obligation upgrades outside its static type system.

**Start reading:** Suvam Mukherjee et al., [*Reliable State Machines: A Framework for Programming Reliable Cloud Services*](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.ECOOP.2019.18) (ECOOP 2019).

---

## Historical pillars and lineage

Several foundational languages and verification landmarks shaped the ideas above. We keep them out of the active hands-on table to stay focused, while noting where each core mechanism came from:

- **Haskell (+ QuickCheck & Liquid Haskell):** Pioneered separating pure computation from side effects (`IO`) directly in the type system, invented **property-based testing** ([QuickCheck](https://hackage.haskell.org/package/QuickCheck), the ancestor of modern differential fuzzing), and introduced SMT-checked **refinement types** ([Liquid Haskell](https://ucsd-progsys.github.io/liquidhaskell/), the direct inspiration for Rust’s `Flux`).
- **Pony:** Invented the 6-level **reference capability** matrix (`iso`, `trn`, `ref`, `val`, `box`, `tag`) for lock-free, data-race-free actor message passing alongside the **ORCA** concurrent actor garbage collector — the exact concurrency foundation Nulang builds on ([ponylang.io](https://www.ponylang.io/)).
- **Ada / SPARK:** Proved in safety-critical production (aerospace, rail, defense) for over 30 years that combining restricted aliasing with built-in contracts and SMT checking (`GNATprove`) delivers formally verified, zero-runtime-error systems code decades before Verus ([SPARK User's Guide](https://docs.adacore.com/spark2014-docs/html/ug/)).
- **CompCert & seL4 (Rocq / Coq):** Demonstrated that even the *compiler* and *binary* trust gaps can be closed — [CompCert](https://compcert.org/) is a formally verified optimizing C compiler, and [seL4](https://sel4.systems/) proved end-to-end refinement from abstract specification down to executable microkernel binary.
- **Session Types (PL theory):** Statically type multi-step message-passing protocols (including dual send/receive obligations and protocol completion) between concurrent processes — a direct theoretical lens for typed actor and durable-task protocols.

---

## Scope of the comparison

This map covers the selected systems. The [companion study](evolution-and-identity.md) covers workflow migration, update correctness and request identity. Neither establishes that combining the mechanisms is novel.

Every single system above excels at **one or more** axes of long-term maintainability — and leaves key gaps open:

- **Erlang** nails runtime fault isolation, supervision lifetimes, and hot upgrades, without static types or formal proofs.
- **Rust + Verus** nails aliasing, native speed, and erased proofs, while async cancellation and I/O liveness stay awkward.
- **OCaml / OxCaml** and **Koka** nail module firewalls and algebraic effects, without built-in crash-safe durability or theorem proving.
- **Lean 4 + Veil** nails mathematical proofs and refinement, without production runtime durability/supervision ergonomics.
- **Austral / Idris 2** nail strict linear cleanup obligations, without mainstream ecosystems or distributed crash semantics.
- **Temporal / Pi Durable** nail practical durability in mainstream languages, without compiler-enforced replay, effect, or lifetime guarantees.
- **Reliable State Machines (RSM / P#)** nails transactional state + durable inbox/outbox delivery with a failure-transparency proof and systematic P# testing, while leaving typed linear draining obligations, non-recoverable external API reconciliation, derived `wake()`, and compiler-checked `v1 → v2` upgrades to convention.
- **ETAS** and **Nulang** come closest to this intersection — ETAS on typed agent effects, trace specs, and policy soundness; Nulang on fusing supervised actors, linear reference capabilities, algebraic effects, and durable state — yet neither yet closes the full loop from **compiler-enforced crash/replay & non-recoverable effect obligations** down to **verified storage/runtime recovery and application invariants**.
