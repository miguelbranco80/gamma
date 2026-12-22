# Gamma rebuild results, 22 December 2026

**Accept the working prototype.** We removed the old property discovery engines and kept the 38 named release requirements. The [previous evaluation](../exp18-prototype/results.md) stands. This decision covers the [ten goals frozen before implementation](../../03-designs/rebuild-goals.md).

The most useful result came from two independent authors. One changed a program to swap the two lane weights on a ferry manifest. The other changed a print request from ten approved spacers to one. The arithmetic was correct in both programs. Both passed every required proof. **Both failed a test that inspected the actual outgoing request.**

A send predicate can compare the command with immutable inputs. A commit predicate can compare the saved values before and after a decision. Today neither can directly compare the actual arguments of a standalone send with the saved approval at that step. This [language limitation](../../ISSUES.md#verification--backends) occurs before the printer receives anything. A stronger solver alone cannot prove a relationship the owner has no way to state in those rules.

## Scorecard

| Frozen goal | Evidence and scope |
| --- | --- |
| 1. One architecture | [Decision authority](../../03-designs/verification-core/adoption.md#decision-authority-22-december-2026) now runs from checked decisions through shared proof rules to named requirements. A failed proof cannot be replaced by a sample. Independent checks caught 1,129 mutations of translations across six plans. |
| 2. Cleanup | [The ledger](README.md#source-inventory) counts 210 reachable verification modules against a ceiling of 280. It identifies 477 removed, 192 unchanged, 17 revised and one new module. |
| 3. Specifications | [Inline and attached rules](spec.test.mjs) had matching verdicts. The payment control produced byte-identical TLA+ and configuration and the same runtime veto. Editing only the companion invalidated old evidence. |
| 4. Tests | [Scenarios](scenarios.test.mjs) drive generated programs and SQLite. They include a millisecond boundary, retries, six event orders, a lost handoff, two callers and a stale receipt. Reopening a store and killing a worker are separate tests. |
| 5. Advisor | [The optional tool](../../advisor/README.md) accepts a model command or supplied response. [Two authored proposals](adoption.test.mjs) gained authority only after incorporation. The interface used an offline stand-in. We did not evaluate provider quality. |
| 6. General verification | [Renaming](../exp18-prototype/names.mjs) preserved the outcomes for four good programs and four faulty edits. Changing the runtime's assignment schema was rejected. The verifier still understands language constructs such as a two-ticket local batch. Identifier scans alone cannot establish generality. |
| 7. Payout and Writer | [Combined CI](owners.mjs) met and reproduced 38 requirements on Payout, 27 on Writer with its caller and 15 on the caller upgrade. These totals include the original requirements. Saved continuations and partially processed batches have sampled restart evidence. |
| 8. Preserve guarantees | [Unchanged requirements](../../scripts/core-checks.mjs) passed and reproduced separately, 11 + 21 + 6. [Transfer](../exp18-prototype/transfer.mjs) replayed 216 histories across 24 variants, detected 15/15 faults and accused 0/6 safe edits. Two safe edits proved equivalent. Four stayed open. |
| 9. New authors | [Three coding agents](independent/README.md) used public documentation and CLI output. The compiler and runtime trees were identical before and after authoring. The rerun reproduced 60 requirements, 40 tests, 48 orders and 208 assertions. There were no human participants. |
| 10. One-command CI | [`gamma ci`](../../compiler/README.md#running-ci) requires declared properties and pinned names, runs matching examples and can recheck a saved directory. A missing name, open requirement, changed example, or mismatched build blocks the run. Optional open questions remain visible. |

## How to read a passing result

Payout used nondecreasing clock samples, a six-day issue window, an owner policy and the declared service assumptions. In the 345-state temporal model, cancellation could time out forever in two states unless both services promised to reply eventually. With those promises, all four declared progress checks held. [Dropping either promise](../../journal/2026-12-22-reply-fairness-across-attempts.md) loses progress again. The original settlement requirement still passes without those two promises.

The four open safe edits were `accept-equal-sample` and `rate-first` on charge, and `reverse-comparison` and `name-first-job` on build. The comparison saw no difference on the supplied histories. It did not establish equivalence. The [earlier labels and independent answers](../exp16-transfer/results.md) were left intact.

In the independent applications, four faulty edits refuted a requirement. Two more left a proof open. All eight failed examples, including the two substitutions described above. [FestivalCue](independent/festival/README.md) needed a nondecreasing clock for its progress result. Its first design left an alarm conditional on clock range. The final design adds a booking read and starts the 45-second interval later. Both unsuccessful controls remain executable.

## Source accounting

Tracked files and physical lines at [the baseline](https://github.com/miguelbranco80/gamma/tree/374f09b4) and [the tested tree](https://github.com/miguelbranco80/gamma/tree/43e71ce0). Counts include comments and blanks. The verification subtotal counts JavaScript modules in the two named directories only.

| Source | Before files | Before lines | After files | After lines |
| --- | ---: | ---: | ---: | ---: |
| `compiler/bin/core` | 76 | 9,728 | 77 | 9,847 |
| `compiler/bin/model` | 610 | 82,169 | 133 | 16,265 |
| **Verification subtotal** | **686** | **91,897** | **210** | **26,112** |
| Top-level command modules | 10 | 2,213 | 13 | 1,891 |
| TLA+ and Lean templates | 11 | 1,225 | 10 | 1,191 |
| Launcher and TLC helpers | 3 | 54 | 3 | 54 |
| Rust sources | 173 | 47,963 | 170 | 47,627 |
| Runtime TypeScript | 12 | 3,421 | 12 | 3,421 |
| Runtime tests | 14 | 2,379 | 14 | 2,379 |
| Advisor including tests | 0 | 0 | 2 | 156 |
| Repository scripts, `.mjs` | 27 | 5,714 | 27 | 5,693 |
| Bench scripts, `.mjs` | 957 | 144,381 | 520 | 64,018 |
| Bench programs, specifications and scenarios | 87 | 6,686 | 102 | 8,011 |

The [cut](../../journal/2026-12-22-retire-property-discovery.md) retired 443 experiment scripts including 352 test files tied to the old work. Their results are historical. Coverage was lost. The [greenhouse](../greenhouse/README.md) no longer gets an inferred running sum. Review no longer finds a known [display overflow](../automatic/view-source.test.mjs) automatically or generates the old specialized validator and reply reports. No benchmark program was removed.

The source checks cover 77 exits, 929 active assignments, 20 replies and 103 views. Another 53 inactive assignments were outside the mutation count. A comparison of six plans cannot certify the compiler. The runtime veto for an attached contract still prints a line in the combined input. Physical effects, delivery guarantees and truthful external evidence remain separate questions.

## Reproducing the run

Use a checkout with full Git history. From its root, install the [CI tools](../../scripts/README.md#tools) and allow the Java and recovery checks to open local listeners. If TLC or Lean is already configured, skip its installer.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
npm run tools:lean
z3 --version
npm run verify -- --group models
npm run verify -- --group applications
npm run verify -- --group inference
npm run verify -- --group reviews
npm run verify -- --group recovery
node --test advisor/advise.test.mjs
node 04-bench/automatic/scalar-decision-audit.mjs
```

All five groups passed locally. Their summaries recorded 150, 75, 7, 9 and 16 successful checks respectively. Those 257 entries include repeated setup and whole suites. The ordinary Rust run passed 131 tests and reserved two TLC mutation tests for [separate runs](../../scripts/verify.mjs). The reviews group included all 14 specification, scenario and adoption tests. We ran with Node 24.22.1, Rust 1.93.1, Z3 4.16.0, OpenJDK 25.0.1 and Lean 4.22.0. The [hosted workflow](../../.github/workflows/verify.yml) uses Java 21. These results report local execution only.

The two offline Advisor tests passed. A [supplementary comparison](../automatic/scalar-decision-audit.mjs) on 44 programs matched 120 initializations and 5,154 successful decisions with their symbolic translations. It excluded 126 trapped evaluations and does not establish that the selected states were reachable.
