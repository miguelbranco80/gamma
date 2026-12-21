# One evaluation of Gamma v1

**The candidate did not pass.** All 38 release requirements passed with rechecks. A separate source audit stopped before it could finish. There were no human reviews. The [frozen criteria](../../03-designs/prototype-criteria.md) require evidence on every item. See the [later driver repair](#after-the-decision) separately.

[Baseline abd20a5f](https://github.com/miguelbranco80/gamma/tree/abd20a5f) · [Criteria 19d3b5fe](https://github.com/miguelbranco80/gamma/blob/19d3b5fe/03-designs/prototype-criteria.md) · [Candidate e6117d9a](https://github.com/miguelbranco80/gamma/tree/e6117d9a) · [Commands](README.md)

## Scorecard

| Criterion | Observed on 21 December 2026 |
| --- | --- |
| Architecture | Shared decision graph and induction rule on the audited paths. Four alternate plan commands removed. **Incomplete** independent check of their translation. |
| Cleanup | [679/679 modules accounted for](inventory.md). 539 unchanged, 139 revised, one removed, eight added. The total grew to 686. |
| Generality | Zero application-specific verdicts found by inspection. Four renamed programs kept the desired verdict and all four changed versions lost it. Three new agent applications needed no compiler edits. |
| Regression | Payout 11/11, Writer and caller 21/21, upgrade 6/6. Each set passed its recheck. **Models group failed** separately. |
| Correctness | 15/15 faults exposed by replay and independent expectations. 0/6 safe edits accused, two proved equivalent and four unresolved. |
| Expressiveness | Executable first insertion search, warehouse and payout all met their specified checks. The approval order test is finite. |
| Verification burden | Zero handwritten TLA+, Lean or Dafny required by these three programs. The owner still wrote rules and independent tests. |
| Generalization | [Three documentation-only agent builds](independent/README.md). 12/12 owner checks proved and 13/13 SQLite tests passed. No independent human build observed. |
| Usability | **Unmeasured.** 0/6 human reviewers. Both tools lack accuracy, review time and authoring cost measurements. |
| Stop | One pinned candidate. The original release list and all 24 transfer inputs are unchanged. No rescoring. |

## What changed for the programmer

- [Binary search](search.gamma) has eight lines of specifications in 26 lines. Seven proof obligations passed and replayed. They cover the first valid insertion position, valid accesses and termination for sorted lists of nonnegative safe integers, without a loop bound. The runner also compared 21,021 small inputs with a linear scan, checked two boundary cases and blocked 11 faulty proof variants. Input validation and copying take linear time. This is a standalone function. Calling it from a machine remains unsupported.
- [Warehouse](warehouse.gamma) adds 77 lines to the original 95. One invariant, 15 postconditions and 156 calculations proved on fresh executions. Five faulty edits each lost a proof. Two more edits still conserved stock. Shipping units back to the shelf violated `ship_units`. Reporting cancellation while keeping a hold violated `cancel_units` and `cancel_ticket`. A separate host display change needed an independent test.
- [Payout](../exp2-payout/payout.gamma) uses the existing [33-line policy](../exp2-payout/payout.policy) and an [85-line test driver](payout.mjs). Gamma proved the five-request ceiling and executed a fifth request. In SQLite the original paid once in 6/6 healthy approval orders. Changing `defer` to `ignore` preserved both request checks and paid in just 2/6 orders. The lost approvals arrived before both checks had finished. Altering only the host to submit epoch zero paid in 0/6. All 18 submissions were accepted. A limit on requests says nothing about whether an eligible approval reaches the bank.

## What changed in the verifier

The [decision rules](../../03-designs/verification-core/adoption.md#decision-authority-21-december-2026) now supply the same exits, saved values and order of effects for the reviewed code paths. A reply consumes its own request. Entering the same state again retires the previous generation. Staying preserves other live requests. The queue and request proofs use those distinctions. The source projection can conservatively admit more paths than the committed machine.

We found no second induction driver or alternate proof after failure in the inspected paths. There are still two public verification profiles. A loop or a `checks` block uses `--core`. Bounded schedules, solver proofs, translation tests and real database observations answer different questions. The [inventory](inventory.mjs) found 386 modules reachable only through review. The two JavaScript directories grew by 527 lines net. The removal of duplicate rules did little to reduce the size of the codebase.

## Comparison with the baseline

The [transfer run](transfer.mjs) matched all 24 rows of the original [two-version results](../exp16-transfer/results.md), including the number of independent scenarios that failed on each edit. The new work added ways to specify and prove a single program. It did not increase the number of defects detected in this comparison.

| Program | Scenario runs | Faults replayed | Safe edits proved | Safe edits unresolved |
| --- | ---: | ---: | ---: | ---: |
| Warehouse | 64 | 5/5 | 2 | 0 |
| Charging station | 72 | 5/5 | 0 | 2 |
| Build coordinator | 80 | 5/5 | 0 | 2 |

All three original self-comparisons passed. The open comparisons were `accept-equal-sample`, `rate-first`, `reverse-comparison` and `name-first-job`. A concrete difference establishes a change. The independent expectations supply its meaning.

## Verification run

| Verification group | Passed jobs | Node test results |
| --- | ---: | ---: |
| models | 149/150 | 293/293 |
| applications | 89/89 | 782/782 |
| inference | 9/9 | 1097/1097 |
| reviews | 3/3 | 1271/1271 |
| recovery | 23/23 | 591/591 |

These runs reported 273/274 jobs and 4,034 successful Node test executions. The job counts include repeated compiler and group checks. There are 266 distinct job names. Node tests are only one part of the jobs. The failure occurred in a standalone audit. The recovery group ran with localhost access for its HTTP and process restart tests.

The [release reader](release.mjs) counted 38/38 named checks and exited 1 because the models group failed. Three additional payment-window requirements were outside the 38. The failure was in [the audit at the frozen revision](https://github.com/miguelbranco80/gamma/blob/e6117d9a/04-bench/automatic/guard-source-audit.mjs#L26-L56). The first call with `guardOut` already saved the local reply proof. The second asked for `source-local-replies.smt2` in the same fresh directory. Exclusive creation stopped it with `EEXIST`. The audit never completed its mutation checks. An incomplete audit cannot establish translation agreement.

The [matched review materials](readers/README.md) ran on both implementations for twelve edits and six balanced schedules. The decision threshold is 33/36 correct Gamma explanations plus either a 20% time saving including authoring and maintenance or four more correct answers than TypeScript. There are zero observations on each side. No percentages or time savings can be estimated.

The candidate ran on arm64 macOS using Node 24.22.1, npm 11.19.1, Rust 1.93.1, Z3 4.16.0, Lean 4.22.0, OpenJDK 25.0.1 and TLC 2026.12.06.053005 (`ee917f6`). All five groups ran once, between 16:13 and 16:37 UTC, on a clean checkout at the same revision. The [test commands](README.md#release-regression) print fresh local evidence directories. Use the pinned revision to reproduce the original result.

## After the decision

The [scored run](https://github.com/miguelbranco80/gamma/blob/2ecc7a87/04-bench/exp18-prototype/results.md) is final. [A subsequent test driver fix](https://github.com/miguelbranco80/gamma/commit/4dc58712) reads the first certificate and checks a separate compiler output against it. [The standalone audit](../../journal/2026-12-21-one-copy-of-a-reply-proof.md) then rejected all 1,129 mutations across the same six programs. The compiler, runtime, original criteria, release list and transfer inputs stayed unchanged. The full evaluation was not repeated.
