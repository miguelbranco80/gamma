# One copy of a reply proof

The [frozen result](../04-bench/exp18-prototype/results.md) includes a failed translation audit. Before consolidation, the audit built one plan for state updates and another to inspect local replies. Both now have the same authority. An output directory for the first plan already contains `source-local-replies.smt2` when an applicable reply exists. The second call tried to create it again.

I kept exclusive creation. Silently replacing a proof could let an audit compare a new claim with the wrong program. In `4dc58712` the [driver](../04-bench/automatic/guard-source-audit.mjs) instead checks the original certificate against separately emitted raw decisions. Each mutation is undone before the next check.

After recording the score, I ran the driver alone. With the [usual prerequisites](../04-bench/exp18-prototype/README.md), from the repository root, the command was

```sh
node 04-bench/automatic/guard-source-audit.mjs --mutate --complete \
  04-bench/exp1-scheduler/scheduler.gamma 04-bench/exp2-payout/payout.gamma \
  04-bench/exp4-payments/writer.gamma 04-bench/auto-holdout/dispatch/dispatch.gamma \
  04-bench/depot/packet/baseline.gamma 04-bench/exp15-counter/original.gamma
```

It rejected changes to 77 exits, 929 active assignment fields, 20 reply fields and 103 view comparisons. Those counts matched the earlier development audit. Another 53 assignment fields were inactive. The reply-only option checked 20 fields in Writer and zero in Payout. The Gamma implementation stayed frozen. The complete acceptance evaluation ran once.
