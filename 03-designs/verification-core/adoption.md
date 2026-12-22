# What I would keep, replace and retire

[Design overview](README.md) · [Run the prototype](../../compiler/README.md#the-verification-core) · [Release checks](../../scripts/core-checks.mjs)

The [22 December rebuild](../rebuild-goals.md) replaces the earlier adoption sequence below. The [review command](../../compiler/README.md#reviewing-a-program) now uses the core for program declarations and the comparison driver for release differences.

## Decision authority, 22 December 2026

For one Payout release, the [executable handler](../../04-bench/exp2-payout/payout.gamma) issues a bank request. Its [policy](../../04-bench/exp2-payout/payout.policy) limits issuance to five. A [separate example](../../04-bench/exp19-rebuild/payout.test.gamma) checks that an interrupted handoff leads to a lookup. The count concerns requests issued by Gamma. A bank debit needs evidence from the bank.

| Responsibility | Current implementation |
| --- | --- |
| Decide what must hold | The owner writes inline rules, attaches a [companion](../../QUICKSTART.md#a-required-specification-file) or selects a policy. Pin required names in the release command so removing a declaration cannot erase a requirement. |
| Generate questions | The [owner inventory](../../compiler/bin/core/owner.mjs) binds declarations and their assumptions to source inputs. The [core](../../compiler/bin/core/analysis.mjs) adds questions about the expressions and protocol operations present in those decisions. |
| Discharge a question | The [source projection](../../compiler/bin/core/source.mjs) and [induction rule](../../compiler/bin/core/preservation.mjs) check local properties. A [temporal projection](../../compiler/bin/core/temporal.mjs) explores schedules with separate results for declared service fairness. Lean checks selected generated propositions. A passing example cannot discharge an open proof. |
| Observe the program | [SQLite scenarios](../../compiler/bin/test.mjs) operate on generated code. [Release comparison](../../compiler/bin/review.mjs) can report a replayed difference. A search miss cannot establish preservation. |
| Decide acceptance | [CI](../../compiler/bin/ci.mjs) requires the selected claims and examples, checks input and build identity, and can reproduce the evidence. There is no call to a retired proof path when a requirement remains open. |
| Propose an additional question | The optional [Advisor](../../advisor/README.md) produces a draft outside the compiler. Only an owner edit can make it part of the required specification or tests. |

The earlier property discovery rules were deleted. No library of workflow patterns moved into the Advisor. The [source ledger](../../04-bench/exp19-rebuild/README.md#source-inventory) counts the remaining implementation. The [independent examples](../../04-bench/exp19-rebuild/independent/README.md) show both proof failures and valid but incorrect commands.

The remaining specialized code concerns language constructs and evidence formats. For example, a [local batch](../../compiler/bin/core/batch.mjs) has a head ticket, a possible second ticket and a reply protocol defined by the runtime. Proofs about such a batch do not extend to arbitrary queues. Ordinary `verify`, `verify --automatic`, `refine` and `recover` still answer separate questions. They cannot substitute a different verdict for an unmet CI obligation.

## Decision authority, 21 December 2026

Take a payout reply that queues another attempt and reenters the same state. Does that leave two live attempts? The state tag alone cannot tell us. Its entry flag retires the old generation before adding the new send. A stay would keep any other live attempt. That distinction belongs to the [shared transition rules](../../compiler/bin/core/world.mjs). An observer can count requests or remember a payment key without redefining entry.

| Entry point | Where the answer comes from |
| --- | --- |
| Build and run | Rust checks and [lowers decisions](../../compiler/src/decision.rs). The TypeScript emitter produces executable handlers. The transactional store implements commit, rollback, delivery and timer ownership. |
| Verify with `--core` | [Structural inspection](../../compiler/bin/core/load.mjs) obtains the checked decision plan. [The graph](../../compiler/bin/core/graph.mjs) retains every exit. [The questions](../../compiler/bin/core/questions.mjs) separate a possible failure before commit from an invariant after commit. [The gate](../../compiler/bin/core/review.mjs) checks each required item. |
| Ordinary verify | The Rust verifier provides bounded model checking and declares its finite limits. [Calculation safety](../../compiler/bin/model/verify-evaluations.mjs) and [source exclusions](../../compiler/bin/model/witness-exclusions.mjs) use the same plan builder and induction rule as the core. A reached model trace alone cannot discharge a requested executable example. The loop and commit checks require the core profile. |
| Review and compare | [Review](../../compiler/bin/review.mjs) assembles evidence. [Compare](../../compiler/bin/compare.mjs) looks for executable differences. [Refine](../../compiler/bin/refine.mjs) checks the pair of actual builds against a common program plus required [scalar and migration obligations](../../compiler/src/refine.rs). A matching sample or a narrower [display claim](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/display-proof.mjs) cannot promote a comparison to preserved. |
| Local loops | A checked array and integer expression has a definedness question. [The loop rule](../../compiler/bin/core/loops.mjs) uses the same [inductive step](../../compiler/bin/core/preservation.mjs) with entry, preservation, exit and decrease obligations. This needs neither an inbox nor a finite array bound. |

### What was removed

- Removed the alternate event, display, receipt and request-origin commands for a single build. A returned sum occupies one exit. Tags and active fields come from the saved values. Extra display expressions extend an immutable prefix of terms only when requested.
- Removed the independent source certificate builder and the evaluation search driver. [The source projection](../../compiler/bin/core/source.mjs) still admits extra deliveries and ignores some guards on committed success. Proving a fact on this larger relation is sound for the subset. Failure there alone does not demonstrate a runtime bug.
- Centralized proof queries and checks of solver termination. A timeout may discard a search guess. It cannot establish the final induction, trigger a second witness proof on different premises, or turn an unproved claim into a pass.
- [Worker verification](../../compiler/bin/core/batch.mjs) and [comparison against earlier queue guards](../../compiler/bin/model/guard-queue.mjs) advance the same prefix. The earlier proof can discard inactive fields. It must establish its saved aliases on every incoming decision before using them to constrain a send.
- [Fresh reply conditions](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-outstanding.mjs), the [post-input proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/after-input.mjs) and [write loss](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-answer-proof.mjs) share the [delivery map](../../compiler/bin/core/world.mjs). A matching answer alone never establishes that no other attempt remains. The saved flag [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-pending.test.mjs) requires a separate uniqueness proof and rejects edits after decision coverage.
- The [live work proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/work-exclusion.mjs) now proves its extra timer premise in the same certificate and never edits the transition. A finite slot history and a lower bound on surviving work answer different questions over the same exits.

### Cost and limits

The [path ledger](../../04-bench/exp18-prototype/inventory.md) accounts for all 679 baseline JavaScript modules. The full verification tree grew to 686. The removal of duplicate decision rules did little to shrink the collection of reports. Of the 686 files, 386 are reachable only through review in this import inventory. Many are paired execution, translation checks and renderers. Keeping those diagnostics has a maintenance cost. Counting files or scanning application names cannot establish semantic equivalence.

The compiler, solver and store remain trusted. Checking a graph against a second walk catches dropped exits, and replay can refute a predicted observation. Neither establishes that every possible translation is correct. Runtime-specific rules such as deferral and retirement must be checked against the actual implementation. A CI claim about an external effect still requires explicit assumptions or an independent observation.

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
| [Induction](../../compiler/bin/core/preservation.mjs), [evaluations](../../compiler/bin/core/questions.mjs), [ranking](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/ranking.mjs) | **Keep the algorithms** | Candidate elimination, site conditions and decreasing measures become consumers of one transition relation. Separate proof search from final checking |
| [Input ranges](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/launch-intervals.mjs), [samples](../../compiler/bin/model/sample-values.mjs), [source prefixes](../../compiler/bin/model/source-prefix.mjs) | **Replace the separate interpretations** | One admission description serves proofs and search. Keep concrete generators as optional strategies. They have no permission to establish completeness |
| [Retry counts](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/retry-counts.mjs), [elapsed limits](../../compiler/bin/model/elapsed-counts.mjs), [reply contrasts](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-contrasts.mjs), [worker exchanges](../../compiler/bin/model/writer-exchanges.mjs) | **Extract the questions and discriminating tests** | Represent counts as independent observations, timing as constraints, contrasts as paired executions and workers as compositions. Retain useful path heuristics until generic replay matches their coverage |
| [TLA+ generation](../../compiler/src/codegen_tla.rs), [pair model](../../compiler/bin/model/Pair.tla.in), [coverage](../../compiler/src/verify/coverage.rs) | **Migrate one projection at a time** | Reuse the action vocabulary, FIFO rules, correlations, independent graph checks and replay controls. Replace hand-maintained duplicate semantics with parameterized runtime and service relations |
| [Lean export](../../compiler/src/codegen_lean.rs), [payment calculation proofs](../../04-bench/exp4-payments/README.md#prove-the-payment-calculation) and [graph lemmas](../../04-bench/counter-proofs/README.md) | **Keep scoped theorems** | Reuse pure functions, checked statements and explicit dependencies. A proof of a helper still needs correct arguments and a validated export |
| [Runtime](../../runtime/README.md), [actual-edge comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs), [witness replay](../../compiler/bin/model/witness-replay.mjs) and [process recovery](../../compiler/README.md#testing-process-failure) | **Keep as independent evidence** | Never replace actual execution with an interpreter generated from the same formulas under test |
| [Release comparison](../../compiler/src/compat.rs), [refinement](../../compiler/bin/refine.mjs), [two-version controls](../../scripts/refine.test.mjs) | **Keep and distinguish** | Schema, fresh equality, differences and in-flight upgrades are distinct claims. Share the product construction where their semantics overlap |
| [Owner audits](../../compiler/bin/audit.mjs), [recipient evidence](../../04-bench/exp8-outcomes/README.md), [policy graph comparisons](../../scripts/policy-graphs.mjs) | **Keep independent** | Generate mappings where possible, validate them, and preserve answers from outside the compiler. Do not infer owner approval from agreement within the program |
| [Review text](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/review-text.mjs), [short report](../../compiler/bin/model/brief.mjs), [CI evidence checks](../../scripts/evidence.mjs) | **Replace verdict assembly** | Presentation reads checked evidence records. A formatter cannot choose between a proof and a failure, alter scope or silently drop an unanswered question |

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

Pick one complete path through the architecture. Extract a single checked input domain, attempt graph, site inventory, observable command count and label for each issue or rollback. Use these to answer the Payout ceiling, Writer's identity at the answer and the late division in the [kiln](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-an-unused-line-change-the-answer). Include an unsupported feature and an empty input type. Run the existing tools in parallel as the baseline. Use the same binaries, profiles and search budgets on each comparison.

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
