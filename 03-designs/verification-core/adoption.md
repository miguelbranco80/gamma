# What I would keep, replace and retire

[Design overview](README.md) · [Run the prototype](../../compiler/README.md#the-verification-core) · [Release checks](../../scripts/core-checks.mjs)

## Prototype decision, 20 December 2026

**Use `gamma verify FILE --core` for the new path.** It is opt-in. The compiler still emits the same executable state machines. No new language syntax is required.

| Decision | What now runs |
| --- | --- |
| Keep | The Rust checker and decision tree, TypeScript output, SQLite runner, independent recipient audits and existing release checks. Both verifier profiles share the [source readers](../../compiler/bin/model/checked-plan.mjs), [candidate elimination](../../compiler/bin/model/relations.mjs) and [clock and text limits](../../compiler/bin/model/evaluation-limits.mjs). |
| Replace | One [attempt graph](../../compiler/bin/core/graph.mjs) supplies the input domain, guards, successful steps and checks. [Questions](../../compiler/bin/core/questions.mjs) drive both [proof](../../compiler/bin/core/proof.mjs) and [replay](../../compiler/bin/core/replay.mjs). Counts and ticket comparisons are observations over these steps. A [single gate](../../compiler/bin/core/review.mjs) combines the requested evidence. |
| Retire from this path | The earlier induction and evaluation drivers and their separate analyses of request totals, rankings and outstanding queues. The prototype also drops unused formulas for successful prefixes of sibling calculations. [Failure attribution](../../compiler/bin/core/failure.mjs) uses the arguments delivered to the actual decision. |
| Delegate | Z3 checks implications. TLC explores the [selected schedule](models.md). Lean checks [reusable laws and their recorded instances](../../compiler/README.md#transaction-laws). An owner still decides what counts as a correct receipt. |

**The prototype leaves the other entry points available.** The previous `review`, ordinary `verify` and outcome audits still cover distinct questions. Full retirement needs the [per-claim comparison](#retirement-criteria) below. In particular, a bound on payment commands cannot replace an audit of bank debits. A match on two tickets cannot establish progress for every possible batch.

The rest of this document records the migration criteria proposed at `cc56aa9f`.

## Why change direction?

The [inventory](../verification-evidence.md#where-the-design-has-drifted) grew from 15 to 605 JavaScript modules under `compiler/bin/model`. The [review entry point](../../compiler/bin/review.mjs) alone has 134 import statements at this revision. These counts identify an area to examine. They are a poor criterion for deleting code.

The decisive evidence is that one component proves a launch value and another cannot start that very program. An unused comparison can change the reported conclusion. A second diagnostic can obscure a stronger first one. A [scratch improvement](../../journal/2026-12-19-a-fact-is-not-a-result.md) increased the number of known facts without moving a single outcome in 645 existing checks.

A replacement earns its place by answering **the same questions**, on relevant programs, with fewer independent interpretations of their behavior. A generic mechanism that loses existing protections is a regression.

## A smaller set of responsibilities

| Owner | Receives | Produces | Must never decide |
| --- | --- | --- | --- |
| Source checker and lowering validator | Source closure and declared protocol | Validated decisions, source correspondence, full site inventory | Which failing branch a proof may skip |
| Runtime contract | Decisions and selected profile | Legal transactions, failures, schedules, recovery and observation points | Which business outcome is desirable |
| Question generator | Checked program, profile and independent promises | Obligations with domain, property, quantifiers, trigger and required scope | Which questions to omit because a solver is weak |
| Proof and model backends | Obligations and reusable checked facts | Candidate invariants, verified implications, finite models and counterexample paths | Whether their own encoding is complete |
| Replay and conformance | Inputs, paths, environment script, real build | Observed histories, mismatches, partial observations and independent evidence | Whether failing to find an input means there is none |
| Evidence checker and presentation | Required inventory and all returned results | Coverage, dependencies, conflicts and concise explanations | New facts about program semantics |

Prefer the compiler's checked structures for the source semantics. Keep an explicit, versioned interchange format for tools that cannot consume them directly. A serialized plan is a view of the validated decisions with checked field and site mappings. Giving it another language with its own evaluation order would reintroduce the problem.

## Reuse by component

| Existing work | Disposition | Reason and exit condition |
| --- | --- | --- |
| [Language checker](../../compiler/src/checker.rs), modules, linear rules, [task validation](../../compiler/src/task/check.rs) | **Keep** | They establish local obligations cheaply before exploration. Preserve the ability to check a task against its generated waits |
| [Decisions](../../compiler/src/decision.rs), [structural checks](../../compiler/src/decision/validate.rs), [TS reader](../../compiler/src/codegen_ts/readback.rs) | **Extend** | Add evaluation order, failure sites and final-artifact coverage. Retain the separate readers and mutations |
| [Scalar extraction](../../compiler/src/refine/scalar/induction.rs), [decision coverage](../../compiler/bin/model/decision-coverage.mjs), [source guards](../../compiler/bin/model/guard-source.mjs) | **Consolidate** | One source of typed facts and paths, plus independent checks on the whole translation. Delete a redundant producer only after both directions of coverage are checked |
| [Induction](../../compiler/bin/model/induction.mjs), [evaluations](../../compiler/bin/model/evaluations.mjs), [ranking](../../compiler/bin/model/ranking.mjs) | **Keep the algorithms** | Candidate elimination, site conditions and decreasing measures become consumers of one transition relation. Separate proof search from final checking |
| [Input ranges](../../compiler/bin/model/launch-intervals.mjs), [samples](../../compiler/bin/model/sample-values.mjs), [source prefixes](../../compiler/bin/model/source-prefix.mjs) | **Replace the separate interpretations** | One admission description serves proofs and search. Keep concrete generators as optional strategies. They have no permission to establish completeness |
| [Retry counts](../../compiler/bin/model/retry-counts.mjs), [elapsed limits](../../compiler/bin/model/elapsed-counts.mjs), [reply contrasts](../../compiler/bin/model/reply-contrasts.mjs), [worker exchanges](../../compiler/bin/model/writer-exchanges.mjs) | **Extract the questions and discriminating tests** | Represent counts as independent observations, timing as constraints, contrasts as paired executions and workers as compositions. Retain useful path heuristics until generic replay matches their coverage |
| [TLA+ generation](../../compiler/src/codegen_tla.rs), [pair model](../../compiler/bin/model/Pair.tla.in), [coverage](../../compiler/src/verify/coverage.rs) | **Migrate one projection at a time** | Reuse the action vocabulary, FIFO rules, correlations, independent graph checks and replay controls. Replace hand-maintained duplicate semantics with parameterized runtime and service relations |
| [Lean export](../../compiler/src/codegen_lean.rs), [payment calculation proofs](../../04-bench/exp4-payments/README.md#prove-the-payment-calculation) and [graph lemmas](../../04-bench/counter-proofs/README.md) | **Keep scoped theorems** | Reuse pure functions, checked statements and explicit dependencies. A proof of a helper still needs correct arguments and a validated export |
| [Runtime](../../runtime/README.md), [actual-edge comparison](../../compiler/bin/model/crosscheck.mjs), [witness replay](../../compiler/bin/model/witness-replay.mjs) and [process recovery](../../compiler/README.md#testing-process-failure) | **Keep as independent evidence** | Never replace actual execution with an interpreter generated from the same formulas under test |
| [Release comparison](../../compiler/src/compat.rs), [refinement](../../compiler/bin/refine.mjs), [two-version controls](../../scripts/refine.test.mjs) | **Keep and distinguish** | Schema, fresh equality, differences and in-flight upgrades are distinct claims. Share the product construction where their semantics overlap |
| [Owner audits](../../compiler/bin/audit.mjs), [recipient evidence](../../04-bench/exp8-outcomes/README.md), [policy graph comparisons](../../scripts/policy-graphs.mjs) | **Keep independent** | Generate mappings where possible, validate them, and preserve answers from outside the compiler. Do not infer owner approval from agreement within the program |
| [Review text](../../compiler/bin/model/review-text.mjs), [short report](../../compiler/bin/model/brief.mjs), [CI evidence checks](../../scripts/evidence.mjs) | **Replace verdict assembly** | Presentation reads checked evidence records. A formatter cannot choose between a proof and a failure, alter scope or silently drop an unanswered question |

This table assigns responsibilities by family. It does not classify every individual file as safe to delete.

## What I would stop building

- Another recognizer for a particular sequence of reply, timer, retry and second caller. Add such histories to regression tests. A necessary new operation should have a precise domain and work for arbitrary legal program names and data.
- Separate private clocks, queue models or acceptance predicates for each search. A narrow optimization can consume a validated projection. It must state where the optimization ceases to apply.
- A generic “safe” badge computed from some successful evidence. Require [named claims and scope](evidence.md).
- A mandatory second implementation in TLA+, Lean or host code for ordinary programs. Keep independent specifications for intent and adapters where they provide new information.
- More syntax to make the old verification files prettier. Resolve genuine missing choices, such as [variable ownership in Writer](pi-writer.md#where-the-language-runs-out), separately.

## What I would delegate

| Job | First choice | Why this boundary |
| --- | --- | --- |
| Type rules, declared protocols, operational semantics and translation checks | Gamma | These define what code runs and which question the tool is allowed to ask |
| Arithmetic, equality, guard implication and candidate validation | SMT solver through explicit queries | Mature decision procedures with models and scoped failure modes. Gamma owns encoding and coverage |
| Stronger invariant discovery | Optional Horn solver or abstract interpretation | Swappable search with the same final implication checks. Add a backend when an important open case justifies it |
| Interleavings, order, fairness and short temporal counterexamples | TLA+ and TLC | Keep replay and readable output. A symbolic checker may help a specific large finite model. It cannot repair missing behavior |
| Reusable algebra and unbounded lemmas | Lean for selected high-value results | Check small theorem statements with explicit premises. Start with transactions, observers, prefix filtering and arithmetic summaries |
| Meaning of a receipt, usable availability promise, client policy, host admission and service evidence | Owner and integration | The running program cannot be the sole authority for its own intended behavior |

[Why3 and Houdini](../../02-studies/verifying-translations-and-loops.md) supply techniques worth adopting. I would start with the present Rust implementation and existing solver connections. Adopting another complete intermediate language would add a translation before showing which obligation it improves. Likewise, P's executable-machine approach and the [recovery proofs](../../02-studies/reusable-recovery-proofs.md) inform the architecture. Their implementations and theorems depend on their own semantics.

## How I would introduce it

### First cut, with no new language features

Pick one complete path through the architecture. Extract a single checked input domain, attempt graph, site inventory, observable command count and label for each issue or rollback. Use these to answer the Payout ceiling, Writer's identity at the answer and the late division in the [kiln](../../04-bench/automatic/README.md#does-an-unused-line-change-the-answer). Include an unsupported feature and an empty input type. Run the existing tools in parallel as the baseline. Use the same binaries, profiles and search budgets on each comparison.

| Acceptance test | Required result |
| --- | --- |
| Five kiln decisions × four equivalent launch spellings | Same obligations and conclusions for each equivalent family. All twelve zero-divisor schedules reproducible. Preserve the independent no-exit proof where applicable. Keep clock conditions explicit |
| Four equivalent integer bounds × three safe and three faulty loop variants | Twelve proofs of division safety and twelve executable failures. The impossible-input controls produce explicit empty-domain results |
| Payout original, counter reset, missing retry, changed key, shifted deadline | Distinct answers for the ceiling, its attainability, command identity and window. A reached sixth request never clears the proof obligation |
| Writer with reversed order, mismatched receipt, substituted entry and retained cursor | Distinguish routing, attempted reply, veto, publication and progress. Correct recovery traces remain accepted |
| Case outside the supported fragment or unavailable solver | Correct site and reason left open. No inherited green result |

These are **targets**. The earlier measurements [for the kiln](../verification-evidence.md) and [for the integer study](../../journal/2026-12-19-a-fact-is-not-a-result.md) are the baseline. The [first implementation](../../compiler/README.md#the-verification-core) now runs these controls in the [automatic suite](../../04-bench/automatic/README.md#the-shared-verification-core). The [first Horn experiment](../../journal/2026-12-19-what-survives-a-transfer.md) also found and rechecked relational invariants across programs. See [what the gate checks](../../journal/2026-12-19-what-the-core-gate-checks.md) for the exercised scope and open comparisons.

### Second cut, runtime and model correspondence

Use the [reusable runtime contract](runtime.md) as a separate deliverable. Replace one temporal projection at a time. Compare admitted inputs, observable branches, finite paths and failure traces, including ordered-clock and default profiles. Mutate the lowering, guard order, timer retirement, stale generation, host placement and recipient independently. Require the appropriate layer to catch each mutation. A shared compiler mistake can fool two of its own backends.

### Third cut, a genuinely different service

The [bare-Git publisher](../../04-bench/exp5-publish/README.md) is already known, so use it as a transfer check. Its critical observation is the conditional ref update and the recorded decision. Two clients can submit identical bytes against one base. One wins. The other must learn that it lost even if the bytes match. The ticket observer, service relation and evidence comparison should work unchanged. The Git-specific facts belong to its adapter and policy.

Then freeze the verifier and give an independent author a **new** service. Preserve their initial code, intended changes, safe rewrites, mistakes and outcomes before exposing them to the implementer. Prior [field exercises](../../04-bench/auto-holdout/field/README.md) and [historical suites](../../04-bench/auto-holdout/README.md) remain regression sets once used to guide design. They can no longer be called unseen tests.

### Retirement criteria

Compare per claim, preserving denominators and tool budgets. Count unconditional proofs, conditional proofs, reached triggers, confirmed failures, spurious paths, unsupported obligations, solver cost, actual examples tried and changes in the questions. Measure human effort separately with a blind review of consequences and assumptions. Give reviewers the same changed program with each report and counterbalance order across reviewers.

Retire an old path only after the new one preserves its justified evidence or an independent review explains a mistaken old result. Keep permanent controls for the old failure. An inconvenient timeout is a reason to improve search or narrow the advertised scope. It cannot justify removing a check from the release policy.

I would stop expansion if the next unrelated service needs a new interpreter for its event order, or if the only measurable gain is more facts and longer reports. That would reproduce the maintenance problem this redesign is meant to solve.
