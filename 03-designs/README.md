# Designs & Prototypes (`03-designs/`)

**[Resume here — contracts and identity](contracts-and-identity.md)** records the next five stages. Start with the workshop and ferry edits that passed every required proof. The plan separates checking an outgoing command from tracking which approval belongs to it.

[Rebuild goals](rebuild-goals.md) fix the ten criteria for separating verification from property discovery. [The results](../04-bench/exp19-rebuild/results.md) cover each criterion and the limits of the surviving checks.

The **[Gamma v1 acceptance criteria](prototype-criteria.md)** fix the scope, baseline and stopping rule. [The scored candidate](../04-bench/exp18-prototype/results.md) did not pass.

**[What I would write in Gamma](writing-gamma.md)** shows binary search, the two-desk warehouse and Payout with their proposed verification rules. The [review](computation.md#which-part-earned-its-place) explains which parts survived tests against the first sketch.

**[How much of Gamma needs rebuilding?](computation.md)** connects local functions, machine decisions, conservation and the questions that still need temporal reasoning.

**[How Gamma should verify a program](verification-core/README.md)** links the original design to the [implemented verification rules](verification-core/adoption.md#decision-authority-22-december-2026). It follows Payout and Writer from code to claims and separates the runtime's obligations from the application's.

**[What does a passing Gamma check mean?](verification-evidence.md)** separates the mathematical argument, the executable example and the promise a person still has to supply.

**[Standalone Gamma](standalone-gamma.md)** records the language decision, both working entry points, current evidence and the next recovery question.

**[Composition and embedding](composition-and-embedding.md)** shows the proposed Gamma application beside the TypeScript host and follows two callers through one shared Writer batch. [The recommendation](composition-and-embedding.md#what-i-would-build-next) follows the SQLite, proof and upgrade experiments.

Start with [the decision core](decision-core.md) to see payout and Writer in application code, explicit decisions and generated TLA+. See [Gamma from scratch](gamma-from-scratch.md) for the proposed programming model and [what a green build would mean](gamma-verification.md) for the verification and security plan. [What helps people write safe code?](safe-changes.md) explains the [experimental evidence](../04-bench/README.md#controlled-experiments) and how to assess the cost of a change.

[Could the old machines be syntax sugar?](machines-and-tasks.md) explains which parts of the current language can carry over to the new design and [what the translations preserved and lost](../04-bench/payout-translation.md).

- [One payout, three ways to write it](payout-languages/README.md) compares handlers, declarative rules and readable dependent types under one public policy. [Compare each decision side by side](payout-languages/side-by-side.md) or read [A · Handlers](payout-languages/handlers.md), [B · Rules](payout-languages/rules.md) and [C · Types](payout-languages/types.md).
- [Should Gamma be rebuilt around dependent types?](protocol-core-decision.md) compares a strong library, a restricted protocol core and a proof-oriented rebuild. It includes proof obligations and criteria for reversing the recommendation.
- [Gamma designed around a payout obligation](gamma-payout-protocol.md) sketches a dependent, linear protocol and a temporal promise. The sketch uses explicit states and could underlie either frontend.
- [What does PayoutFlow owe the caller?](payout-contract.md) proposes independent guarantees, assumptions and counterexamples for comparing designs.
- [Which parts of evolution belong in Gamma?](evolution-decisions.md) connects the literature and paired observations to decisions for the next experiment.
- **[gamma-thesis.md](gamma-thesis.md)** — **Hypothesis v1 (pre-implementation):** The four-pillar stratified verified-machine core (`γ`), compared with 13 systems (including Reliable State Machines) and 5 historical pillars in [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), with explicit `γ0` vs. `γ1+` scoping and falsification criteria.
- **[gamma-guide-bet1-statechart.md](gamma-guide-bet1-statechart.md)** — **Candidate Guide — Bet 1 (Minimal Statecharts + P Discipline):** Complete Go-style guide using explicit non-blocking states, strict 5-rule zero-shortcut grammar (named AND records, unit/single-payload OR variants, `with` record updates, full-state `enter`/`stay`), exact TS ↔ Rust type mapping, and `emit`/`send` external boundaries.
- **[gamma-guide-bet2-syncflow.md](gamma-guide-bet2-syncflow.md)** — **Candidate Guide — Bet 2 (Synchronous Direct Flow — Céu/Esterel Style):** Complete 1-to-1 mirror guide using straight-line `await`, lexical `par`/`race`/`watching`, immutable `loop`/`select`, explicitly named `checkpoint` frames, and the exact same 5-rule data grammar, type mapping, `emit`/`send` boundaries, and generated runner.

---

## Side-by-side summary: Bet 1 vs. Bet 2

The two designs aim to share data, effects and recovery semantics. Flat Bet 1 has a working subset in the [quickstart](../QUICKSTART.md). Bet 2 remains a proposal. The comparisons below are hypotheses.

| Dimension | Bet 1: Minimal Statecharts + P | Bet 2: Synchronous Direct Flow (Céu) |
| --- | --- | --- |
| **Mental model** | Pure `(State, Event) → (NextState, Commands)` | Straight-line reactions between `await` / `select` |
| **Linear workflows (`Reminder`, `PayoutFlow`)** | Clear, slightly more boilerplate carrying fields across states | **Shortest & cleanest** (`watching` + `race` + `par`) |
| **Reactive multiplexers (Pi `Writer`, Raft)** | **Cleanest** — overlapping events are first-class states | Requires `loop` + `select` (turns back into a state loop) |
| **Live `v1 → v2` upgrades** | Named states expose suspension points. Timers, replies, queued inputs and client compatibility need separate checks | Checkpoint identifiers must also account for partially completed parallel branches |
| **Compiler & Lean 4 soundness proof** | Explicit control flow reduces lowering, though model fidelity remains unproved | Harder (trail flattening + nested `par`/`race` proofs) |
| **Novelty profile** | Practical engineering synthesis (Go/Rust style) | Needs an evaluation of live nested trail migration against prior workflow research |
| **Evolution path** | Reuse the explicit syntax over [typed decisions](machines-and-tasks.md#what-i-would-build) and keep today’s compiler as a control | Add structured waits over the same decisions after checking what survives suspension |
