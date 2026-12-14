# An active worker that looks idle

Both ledger rows exist. Ann's confirmation keeps timing out. Should Bob be able to finish? [The SQLite experiment](../04-bench/exp4-payments/delivery.test.ts) delays the first reply for a hundred polls. A shared Writer keeps both at `Posted`. Separate Writers let Bob finish. Both eventually reach `Paid` after releasing the reply, with two bank posts in total.

I removed only the `Storage.watch::Confirmed` promise. The old shared model still passed `Completes` across 331 states and replayed all four required histories. The independent model failed when the polls alternated between customers.

Why did the number of workers matter? When one worker gets two identical replies, the program counter, recipient, queue and last event can all stay the same. TLA+ weak fairness then treats repeating that step as doing nothing. The successful confirmation is still available. The only way to satisfy the assumption about scheduling was to obtain a successful reply.

[The model](../compiler/bin/model/Pair.tla.in) now flips one bit on each scheduled action. Repeated timeouts count as activity. Removing the promise fails in both deployments, with nine steps replayed in each and a repeating timeout. The real experiment checks a finite delay. The infinite continuation is a model result.

[CI](../04-bench/pair-controls.mjs) now removes each of the three payment and four publication progress groups separately. Each change must break completion. This checks that the example needs the assumption. Whether an actual recipient meets it is still a separate question.
