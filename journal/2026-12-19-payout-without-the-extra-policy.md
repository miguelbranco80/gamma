# Payout without the extra policy

19 December 2026

An extra owner policy supplied observations of how many times the bank had been asked to pay. I removed that file from the command. Could Gamma still decide the settlement property written in [Payout](../04-bench/exp2-payout/payout.gamma)?

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma \
  --core --temporal --monotone-time \
  --require model/Live_settling_eventually_finishes
```

The first table had 14 cells and 56 rows. Timeout, absence in the lookup and another retry could repeat forever. The [path refinement](2026-12-19-when-a-loop-is-impossible.md) found eleven tests of the saved attempt count across three states. The rebuilt table had 25 cells and 99 rows. It retained every old decision after forgetting those new bits. At decision 18 the old repetition was impossible. On the refined schedule TLC checked 337 states and 1,190 transitions. Settlement held. Cancellation could still remain in `Draining`.

A one-line change to reset the counter preserved the model counterexample. Three turns ran in SQLite. The fixed cutoff still matters. This model forgets the relationship between repeated five-second waits and the six-day window. We have evidence of excess requests and a failed model check. Neither establishes infinite retries in wall time.

[Grain intake](../04-bench/grain/main.gamma) independently benefited. Its lab retry is a choice between `First` and `Last`. Sending the retry back to `First` preserved a replayable cycle. The [controls](../04-bench/automatic/core-programs.test.mjs) check both mutations and also cover ordinary tasks that have no local worker.
