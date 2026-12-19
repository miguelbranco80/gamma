# What CI should tell a reviewer

[Design overview](README.md) · This is a proposed reporting and release contract. It adds no commands to the [current CLI](../../compiler/README.md).

Lead with a consequence, then expose the smallest reason for it. For the broken retry counter, I would want this on the pull request.

```text
Payout can issue a sixth payment request.
First disagreement on retry 1, attempts = 1, requests issued = 2.
After approval, repeat timeout → negative lookup → retry five times.
The owner allows five requests. No remote debit was observed by this check.
```

For Writer a successful guard can be as useful as a failure.

```text
The worker proposed a receipt with the right posting and the wrong ledger entry.
The verifier stopped publication. Ann still waits. Bob cannot pass her.
The restart check needs the original watch to remain recoverable.
```

These are illustrative explanations. The [implemented prefix checks](../../04-bench/automatic/core-payout.test.mjs) locate the first bad count, the earlier fifth request, a veto and an automatic expiry in recorded histories. The exact review must link the specific run, evidence and source revision that support each sentence. A user should be able to ask what was assumed without opening a solver log.

## One question can have several answers

For each claim record **what was asked** separately from **what was found**. Keep observations and proof attempts as a set. Do not pick the most impressive item and discard the rest.

| Dimension | Required content |
| --- | --- |
| Identity | Stable policy name or generated rule plus declaration, site and observation. Tie each instance to the source tree, imports and build |
| Meaning | Universal safety, existence, eventuality, bound, equality, inclusion or change in an assumption. Record the formula and the interpretation of each observed field |
| Subject | Checked source, core, generated model, linked executable, actual runner, host or external authority |
| Scope | Supported entries and migrations, version pairs, environment, data domain, time, capacities, number of actors and allowed failures |
| Dependencies | Lowering and backend correspondence, runtime profile, authority, relied-on lemmas, assumed contracts and fairness premises |
| Coverage | All applicable sites, transitions and outcomes, unsupported parts, excluded triggers and justifications |
| Evidence | Checked implication, proof term and theorem, finite model, counterexample path, execution, independent record or tool diagnostic |
| Reproduction | Inputs and choices, consumed artifacts, tool versions and options, status, resource limits and a reviewable explanation |

Use stable logical IDs to match a question across releases. Use content identities for the precise meaning within one release. Two formulas with the same human name and different observers are different claims. If automatic matching across refactors is ambiguous, show a removed claim and a new one until someone confirms the mapping.

### Give results their proper meaning

| Evidence | What it can close |
| --- | --- |
| Checked proof over the stated domain | The named mathematical claim under the listed assumptions and trusted components |
| Completed TLC exploration | The named property for that model. Transfer to a wider scope requires a checked relation |
| Concrete execution with matching inputs | Existence of that behavior at the executed boundary. It can disprove a universal claim in scope |
| Abstract failing path | Violation in the abstraction. A candidate application failure until connected to the program |
| Exclusion by checked contradiction | The trigger cannot occur in that domain. It cannot satisfy a requirement to demonstrate the trigger |
| Open, unsupported, resource limit or missing tool | No conclusion about the unanswered portion. Retain the reason and the strongest completed subclaims |

Apply qualification to each individual result. “Proved under a clock margin” stays conditional until the calling environment supplies that margin. “All successful answers are valid” can be true while every valid launch is refused. A fully checked finite type with no inhabitants is a distinct result from an absent solver.

A **proof** and a **counterexample** to the same proposition on the same identified scope are incompatible. Stop promotion, retain both and locate the first discrepancy among input, translation, model, execution and observation. A proof about queued instructions and a trace of two debits can both be correct. Compare the claims before declaring a contradiction.

## The rules for combining evidence

Connect results by explicit implications. For Payout the connection to a particular runner needs several premises.

```text
source → checked lowering → reachable decisions → at most five issues
                                              + commit correspondence
                                              + executable correspondence
                                              + runtime assumptions
                                              → bound for this linked runner
```

A different edge would be needed to reach a bank claim. Those dependencies prevent accidental upgrades in meaning.

1. **Cover the required objects.** Enumerate obligations from the checked program and the owner policy independently of the solvers. Require one disposition for every ID. Check duplicates, missing imports, missing guard failures, and extra claims without an origin. A verifier must never determine its own denominator by counting the questions it happened to answer.
2. **Respect direction.** A superset proof applies to a smaller domain when the embedding and assumptions hold. An example for the smaller domain may establish existence in the larger one. Neither reverse direction is automatic. Safety, progress and existential coverage have [different transfer conditions](models.md#when-does-the-result-transfer).
3. **Discharge premises by explicit implication.** A proof under assumption `A` can serve a consumer under `B` only if `B ⇒ A` for that use. Preserve all undischarged premises. Break cycles by validating a joint inductive argument, never by mutual citation.
4. **Validate the actual artifacts.** Check the exact executable, policy, selected profile and proof statements, including allowed Lean axioms. An SMT query and solver result are replayable evidence under trust in that encoding and solver. Keep proof-object validation distinct. Tie the executable to the code that was analyzed.
5. **Keep diagnoses independent.** A replayed error cannot displace a stronger proof that all exits are blocked. A successful replay cannot remove a failing safety proof attempt. A runtime guard preventing publication cannot erase the invalid proposal.

One end-to-end claim sometimes needs a conjunction. For each fresh Payout linked to a specific host, an argument for at most one debit might require unique order admission, conserved operation identity, atomic recipient deduplication, and exclusion of late arrivals after retention. If the last premise has no owner, the result remains conditional even with an impeccable five-request proof.

## How much an author needs to provide

**First fifteen minutes.** An ordinary program supplies types, state transitions, call sites, guards, waits, timers and public views. Generate basic obligations automatically. Show likely questions separately from violations. For instance, the verifier can notice that the only exit from a wait needs a positive receipt and show how the system can get stuck. It cannot decide whether an operator should intervene after an hour.

**Owner review.** Add just the independent choices the code cannot supply. The five-request ceiling, the need for a fifth-request example, acceptable final statuses and the mapping from an order to a receipt are different requirements. An independent predicate over a recipient's rows can be more valuable than another assertion over internal tags. Reuse named policies for common service protocols only when their stated assumptions really apply.

**Integration.** Record the actions and evidence the host supplies, including admission and placement, callback delivery, operation identity, recipient behavior, clock and recovery ownership. Generate candidates and traces where possible. Keep independent recipient records and the policy author separate from the implementation being checked. A generated adapter mock is useful for reachability and cannot certify the actual provider.

**Proof specialist.** Prepare reusable lemmas for translation, transaction algebra and frequently used domains. A custom theorem about a user's data structure can be valuable. It should be an explicit escalation for an important open question, with an independently reviewed statement.

## Release policy

The following is a design for CI. It is deliberately stricter than an exploratory code review.

| Stage | What runs | Blocking condition |
| --- | --- | --- |
| Edit or build | Language checks, coverage of the supported lowering, inexpensive implications | Malformed program or unvalidated output required to execute |
| Pull request | Changed obligations and dependencies, previous policy, small model and replay, negative controls | Counterexample in scope, weakened question without approval, missing required trigger, unexplained evidence conflict or required claim still open |
| Promotion | Exact artifact and host profile, larger required models, runtime and migration evidence, authoritative integration checks | Mismatch in artifacts, missing mandatory evidence, unjustified assumptions or insufficient scope |
| Operation | Compare promised effects and replies with independent observed records, preserve unresolved work | Escalate a discrepancy to its owner. Never treat monitoring as retroactive proof |

A project can explicitly require bounded evidence for a particular risk. State that bound in the release policy. CI must not silently lower a proof requirement to a model check or a passing test. Exploratory findings alone need not block every project.

### A concrete minimal review set

| Claim per release | Evidence to require | A control that must remain visible |
| --- | --- | --- |
| Payout issues at most five requests from a fresh instance | Inductive proof over committed commands plus correspondence to the chosen runner | Counter reset admits a sixth issue |
| A fifth payment can be queued | Feasible witness with four valid retry cycles | Disabling retries makes this fail while preserving the ceiling |
| Payout honors the original local cutoff | Arithmetic and data-flow proof plus tested handoff rule | Extend the cutoff on the third request |
| Writer replies only to the correct outstanding subject | Queue invariant, checked worker and task decisions, atomic group contract | Keep the old head after replying |
| Only confirmed ledger entries reach a caller | Independent evidence rule and a veto at the linked boundary | Change only the entry under the right operation and posting |
| Every accepted caller can eventually get a result | Progress proof or explicit finite scope with service premises | Missing original write and endless negative watches. Without a stronger service agreement leave this open |

## Keep the result reviewable

The top level should fit a code review. Group repeated consequences by the first failed obligation. Link to the relevant source and shortest discriminating input. Show unresolved work and the owner of each assumption. Offer a separate view for the full graph, generated TLA+, solver inputs, proof objects, model limits and executable traces. Do not include private request bodies or live credentials in review artifacts. Use reproducible synthetic inputs or an access-controlled reference where a real record is essential.

A [hosted replay failure](../../journal/2026-12-19-a-verdict-without-its-reason.md) illustrates a specific requirement. An incomplete check must retain its last confirmed observation, failing stage and underlying diagnostic even when a test only asserts the overall verdict. Preserve the original failure separately from any successful rerun.

The design goal is for a reviewer to understand **why this edit changed a guarantee**. Counting passed checks, tool invocations or inferred facts is a poor substitute.
