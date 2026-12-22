# What does a passing Gamma check mean?

On a new program I want to ask two different questions.

1. Can the worker make the decisions the control model relies on?
2. Do those decisions implement the policy I meant?

The first question includes a lot of work the compiler can do on its own. The second needs a reference. Sometimes the previous release suffices to show a change. It cannot tell me whether I wanted that change.

## Is this just a way to write TLA+?

The mathematics overlaps. In TLA+ I could describe the kiln, state a fact about every step and prove it. In Gamma I need to make the kiln **run**. I write the handler that receives a real message and queues durable work. The compiler should derive the obvious obligations from that same code. Otherwise I still have to maintain two accounts of the behavior.

Gamma currently emits TypeScript and a TLA+ abstraction. The [induction plan](../compiler/src/refine/scalar/induction.rs) is another projection of the checked decisions. Its solver can reason about the numbers a control graph forgets. That mapping is a source of risk. Sharing facts across analyses and checking the mappings against the executable matters more than adding another backend.

One candidate for a general algorithm is to infer integer bounds from validated input, carry them through the state machine and prove safety at the point of use. A sound, incomplete algorithm is useful here. For a general computation followed by a bad division, deciding whether the division runs would decide whether the computation halts. For a specific finite graph the question is decidable, but the graph may omit what matters. Keep unresolved cases visible.

## One program, three answers

The [kiln](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-an-unused-line-change-the-answer) accepts one batch number. A worker can finish on a reply or finish by emptying the kiln after 31 days. The interesting lines are

```gamma
type Lot = Int where self == 211 * 19
```

```gamma
state Cooling(shelves) after 31d => Empty {
  on Yard.collect::{Collected | TimedOut} => enter Done(1)
  on Empty => enter Done(120 / shelves)
}
```

Say the program enters `Cooling(0)`. A prompt worker collects the batch and finishes. A worker waking on day 31 handles the timer before dispatching the request. The division throws. The database still contains the due timer.

- **Model.** TLC can see both arrows to `Done`. The [control abstraction](../compiler/README.md#assumptions-and-bounds) describes successful decisions. It can pass the bounded progress check.
- **Example.** A single failure in the generated application on that schedule refutes the claim that the division is always safe. The early worker shows why it would be wrong to claim that nobody can finish.
- **Proof.** Change the reply handler to `stay Cooling(shelves)`. Now every entry saves zero and every successful self step preserves zero. Leaving requires a nonzero divisor. The [exit check](../compiler/bin/model/blocked-exit-query.mjs) can rule out **every** successful exit from this state, including after any number of self steps. A [separate launch](../compiler/bin/model/blocked-exit-evidence.mjs) checks that the state is reachable. The [property checker](../compiler/src/verify/evaluations.rs) determines whether an outstanding promise actually requires leaving.

These three answers can coexist. A passing bounded check, a proof over a restricted transition relation and a recorded execution have different scopes.

## What is automatic?

| Question | How Gamma answers it | What the reader still needs |
| --- | --- | --- |
| Could this handler drop a linear value or omit a reply? | Language rules in the [checker](../compiler/src/checker.rs) | Which resources and replies belong in the interface |
| How many times can a payment be requested? | [Inference](../compiler/bin/model/induction.mjs) over source decisions or a [Lean proof](../04-bench/automatic/bounds/README.md) on an exported finite graph | Which count matters and what the recipient does with the calls |
| Can this calculation fail on any permitted input? | [Z3 checks](../compiler/bin/core/questions.mjs) at the program point, including earlier guards and inferred facts where supported | Which operations were covered, validator assumptions and any margins |
| Can the workflow reach this failure? | [Symbolic paths](../compiler/bin/model/source-prefix.mjs), sampled schedules and [guarded SQLite replay](../compiler/bin/model/expression-replay.mjs) | A simulated answer may differ from real service behavior |
| Must a particular outcome eventually occur? | An author supplies a temporal requirement. [TLC](../compiler/README.md#checking-a-contract) explores its model. Some obligations can also be refuted directly from the source. | Model bounds, fairness and assumptions about delivery and progress |
| Was this the authorized payment, applied exactly once? | Compare the intended identity and amount to [independent recipient evidence](../04-bench/exp8-outcomes/README.md) | The authorization relation, recipient guarantees and trustworthy records |

### Where the mathematics enters

An invariant is a fact that holds initially and survives each allowed step. The [inference loop](../compiler/bin/model/induction.mjs) proposes a finite set of facts, including equalities between saved fields and arguments, numerical bounds and counts of queued calls. It removes a guess if an incoming step can break it or the solver cannot settle it. Losing a guess means checking affected successors again.

The final check discards the intermediate answers. It asks whether there is an abstract opening and whether any opening or step violates the surviving conjunction. This is [Houdini-style elimination](../02-studies/automatic-verification.md#checking-many-guesses-together) followed by an inductive check. The suggestion vocabulary affects which proofs we can find. A guessed fact earns its place only through the final check.

An SMT script that can be rerun is useful evidence. It still trusts the translation, the logic used to assemble the question and the solver. The source comparisons and runtime tests catch some mistakes in those translations. The Lean proofs cover selected statements. There is no end-to-end proof of the compiler, database or host.

## Where the design has drifted

At `5a59ac6`, `compiler/bin/model` held 15 tracked JavaScript modules with 1,521 lines. At `cc56aa9f` it held 605 with 82,235 lines. These counts include reporting and search. Counting modules cannot measure soundness. A better test is whether two analyses of the same program can use each other's results.

At `cc56aa9f` the [launch analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/launch-intervals.mjs) proved that the only possible batch is 4009. The [timer search](../compiler/bin/model/forced-timer.mjs) could start zero runs. Inserting an unused `let seen = batch > 4008` gave the [sampler](../compiler/bin/model/sample-values.mjs) the missing value. This changed the CI outcome with the same runtime behavior and a byte-identical control model. The original calculation had remained explicitly open. Strict `--require Evaluations` would already have stopped on incomplete coverage.

## Direction

The [proposed verification core](verification-core/README.md) develops this direction for Payout and Writer.

Keep the standalone state machine. Consolidate the verifier around one account of inputs, successful decisions, failed decisions and durable work. Keep independent checks of that account.

- Every analysis should identify the property, source location, assumptions, build and scope of its conclusion. A proof about one source expression cannot close an issue about a remote payment.
- Make the results of validator and transition checks reusable. Other searches can consume proposed examples too. Only a checked implication can strengthen a proof.
- Put schedules and data guesses behind a common replay interface. A newly discovered path can explain a failure. An unsuccessful search must leave a question open.
- Use equivalent rewrites, real behavioral changes and repairs as separate controls. Count new proved obligations, new observed failures and unresolved questions separately. Keep the initial measurements.
- Add syntax when two sensible interpretations require the author to choose. A lost result between two verification passes is an implementation problem.

The next useful test of this design is whether one improvement benefits unrelated checks and programs. Adding a separate analysis for every example would make the underlying maintenance problem worse.
