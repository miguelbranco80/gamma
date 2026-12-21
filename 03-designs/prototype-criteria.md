# Gamma v1 acceptance criteria

Frozen 21 December 2026 before implementation. [Baseline abd20a5f](https://github.com/miguelbranco80/gamma/tree/abd20a5f). The question is whether Gamma helps people write and review safe executable programs at reasonable cost. This is a prototype decision. Production readiness is a separate question.

| Criterion | Required result |
| --- | --- |
| Architecture | One verification engine. Zero legacy engines or fallback routes. |
| Cleanup | Account for all 679 existing verification modules. Delete redundant implementations. |
| Generality | Zero application-specific checks inside Gamma. |
| Regression | Preserve all 38 mandatory verification guarantees. |
| Correctness | Detect all 15 seeded bugs. Zero false alarms on the six harmless rewrites. |
| Expressiveness | Implement and verify binary search, warehouse and payout in Gamma. |
| Verification burden | Zero handwritten TLA+, Lean or Dafny required for those applications. |
| Generalization | An independent developer builds a new application using only the documentation, with zero compiler changes. |
| Usability | Human reviewers achieve at least 90% accuracy and either 20% faster reviews or materially better accuracy than TypeScript with tests. |
| Stop | Evaluate one frozen candidate once. Record every result, including failures, without changing the criteria. |

## How to score

- **Architecture and cleanup.** Trace production verification, comparison and review from the commands to the rules they use. Every proof about a decision needs the same authoritative semantics. Independent backends, translation checks, executable tests and external audits have distinct jobs. Moving a legacy engine behind a wrapper fails. Account for the baseline Git paths ending in `.mjs` under `compiler/bin/model` (610) and `compiler/bin/core` (69), including the reason for each retained family. Inspect the code for application names and workflow patterns that decide verdicts. A search heuristic alone cannot prove a claim.
- **Regression and correctness.** Pin the [11 Payout, 21 Writer and caller, and 6 upgrade checks](https://github.com/miguelbranco80/gamma/blob/abd20a5f/scripts/core-checks.mjs) with their original assumptions, evidence and rechecks. Use the [frozen 24 variants](../04-bench/exp16-transfer/results.md) and their 216 independent scenario runs. Credit a fault only for a concrete difference against the original on a faulty edit, confirmed by execution. A replay identifies a change. Intent comes from the independent cases. On safe rewrites report equivalence, unresolved comparisons and false accusations separately. Preserve the two existing equivalence proofs.
- **Programs.** Use the [proposed examples](writing-gamma.md) as behavioural targets. Check first insertion position, termination and valid subscripts for sorted input. Check stock conservation and ticket changes across requests. Check the payment ceiling, reaching five and all six healthy approval orders in the [observed schedules](../04-bench/exp17-computation/review.md#3-payout-can-succeed-and-still-lose-an-approval). Label finite evidence, proofs and assumptions separately. Count application-specific proof code even if hidden in a generator.
- **Independent use.** Freeze the toolchain before the independent build. Record who used it, which docs they saw and whether their application ran. No implementation coaching. An agent exercise must be labelled as such.
- **Human benefit.** Use six human reviewers, twelve matched edits per person, six per tool, with balanced defects, harmless edits and tool order. Each edit gets three readings per tool. Score a decision only with the correct explanation. Include authoring and maintaining checks in total person-time. Require at least 33/36 correct for Gamma. Material improvement means four additional correct decisions out of 36. Report raw scores and times for both tools. Agents cannot supply human measurements.

Development tests may run throughout. Freeze the candidate before the final evaluation. A timeout, unsupported claim or missing participant supplies no positive evidence. Any failed or unmeasured criterion prevents an overall pass.
