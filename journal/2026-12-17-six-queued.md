# What did the sixth payment change?

17 December 2026

I compared the [ordinary payout](../04-bench/exp2-payout/payout.gamma) with a version that always saves one as the attempt count. The short answer was `done changed from true to false`. The full report already had a much better answer. I had stopped reading at the first field that differed and missed the consequence for the queue.

[The two SQLite runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-we-reach-the-sixth-payment) agree through five payments and see the same fifth negative lookup 70 seconds in. That reply ends one program in `NeedsReconciliation`. The other waits. Its timer fires five seconds later and the store queues payment number six. The earlier program has no such timer. Running the whole candidate script against both releases would ask for an impossible input.

The short review now puts the previous ceiling and the observed count together, with the point of divergence. The remaining clock proof supplies a very different number, 103,680, under its timing assumptions. These are three different facts. Six is an actual queue count in a simulated schedule. Five was a limit on the previous program. The clock bound says what remains provable even with the broken counter.

I reran the CLI, the [count tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bound-replay.test.mjs) and the short report controls. Removing the shared witness leaves a candidate-only observation. A mismatched digest or a count that disagrees with the rows no longer qualifies for this summary.
