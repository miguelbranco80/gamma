# What can a reader tell from the charger report?

One agent per report format read the [charging brief](charge/README.md) and eight anonymized outputs in the same order. No reader saw the program, edits, answer key or alternate reports. The question was whether the report showed a concrete departure from the brief and what a user could observe. An agent could answer that the evidence was insufficient. These are independent readings by instances of the same model. They do not measure human effort or the complete contents of the machine-readable evidence.

The [edits and expected outcomes](charge/cases.mjs) were frozen first. We chose the charger for this follow-up after seeing its tariff discrepancy. It has both a direct numerical answer a reader can check and a recovery path where the reported answer depends on the history.

| Case | Actual change | Single `review --brief` | Core with temporal model | Paired `review --brief` |
| --- | --- | --- | --- | --- |
| A | Retry a debit after a missing lookup | Saw another debit after recheck | Saw seven handoffs in one run | Saw a second queued debit |
| B | Write an unchanged equal reading | Insufficient | Insufficient | Insufficient |
| C | Restart the timer on restoration | Saw the old deadline pass while still active | Insufficient | Saw the new due time |
| D | Accept a receipt for a different amount | Saw the same receipt disputed directly and accepted via lookup | Insufficient | Saw Disputed become Paid, missing receipt values made the conclusion tentative |
| E | Original | Insufficient | Insufficient | Proved preserved on fresh starts |
| F | Truncate fractional cents | Insufficient | Insufficient | Calculated 4 cents for 100 Wh, saw 3 |
| G | Reverse multiplication operands | Insufficient | Insufficient | Insufficient |
| H | Accept a stale closing reading | Insufficient | Insufficient | Saw 1 Wh after 100 yield Free |

The original and two rewrites produced no accusations. The single-program reader identified three violations, the core reader one and the comparison reader four plus a likely fifth. Together the two earlier reports supplied clear evidence for all five. The second debit was visible in all three. The physical cutoff and actual debits are outside these reports.

Two details matter. Every core summary warned about termination. The service deliberately permits waiting for an operator. The paired report for D shortened the very reply a reader needed to see. The single-program receipt comparison gave the missing evidence, including a 15 Wh invoice accepted with a 0 Wh answer.

## Repeat the reading

After the [study run](README.md#reproduce), set `CHARGE_RUN` to the fresh directory printed for charge and run

```sh
node 04-bench/exp16-transfer/reading.mjs "$CHARGE_RUN"
```

The [packet generator](reading.mjs) uses the existing brief renderer on the saved JSON. It runs the same temporal command again in text mode. Give each reader just one output file and the charging brief without following links. The previous answers are now public, so a reader familiar with them is no longer blind.

## Extending the short-report check

Two more agents read the [stock](stock/README.md) and [build](build/README.md) briefs with the same instructions. One received only the single-program reports for those services, the other only the two-file reports. They saw neither the sources nor the scoring key. We omitted the core temporal reports for this extension because the original build's temporal check could not run. Use the packet command above with the corresponding run directory and the extra flag `--brief-only`.

| Service | Single-program reader | Two-file reader |
| --- | --- | --- |
| Stock | No concrete departures. Every brief described an open service with no pending work. | A, C, D, F, H. Missing refund, refusal of an exact fit, lost shipment count, unexpected response to stale cancellation and forgotten order number. |
| Build | A and F. Wrong package accepted and repeat on successive timeouts. | C, D, F. Repeated stage, ignored cancellation and third assembly. H suggested early packaging but lacked input depths. A lacked the package contents. |

Across the three applications I count five concrete departures identified from the earlier single-program briefs. From the two-file briefs I count twelve clear departures and two partial explanations. The charger receipt and the build with unequal depths lacked key values. A changed package outcome alone was insufficient. These are my retrospective classifications of the readers' answers, with a changed stock reply counting even when the reader missed the more serious effect on a later hold. There was no accusation on an unchanged program or rewrite.

The blind readings only test what made it into the chosen reports. For example the changed build depth is present in the longer JSON trace. It gives code depth two, asset depth one and a transition to Packaging with the second code job still outstanding.
