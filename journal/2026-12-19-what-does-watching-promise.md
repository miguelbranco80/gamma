# What does watching promise?

19 December 2026

The name `find_receipt` sounds more ambitious than [Writer's actual clause](../04-bench/exp4-payments/writer.gamma). It says `Writing ~> Watching`. The finite model satisfies that clause under its host and scheduling assumptions. It also admits a fair execution in which the watch times out forever. A write claimed and lost before handoff can lead to the same loop. The [SQLite test](../04-bench/automatic/core-transactions.test.mjs) exhibits a finite prefix. The infinite suffix belongs to the model.

I checked the [generated TLA+](../compiler/bin/core/Core.tla.in) with TLC and compared its entire labelled graph with the [separate scheduler](../compiler/bin/core/schedule.mjs). Writer has 38 states and 112 edges, including explicit idle steps. Payout with the payment policy has 347 and 1,294 when the clock can regress. With monotone samples it has 345 and 1,222. The latter profile satisfies the approval and settlement responses. The checking and draining responses can both fail under endless unsuccessful cancellation. Weak fairness requires another enabled settlement. It cannot decide the service's answer.

The [controls](../04-bench/automatic/core-temporal.test.mjs) remove read reclaim and then change only the fairness formula. Comparing state counts would miss the first edit. Comparing edges alone would miss the second. The [cycle checker](../compiler/bin/core/fair.mjs) independently checks both the verdict and each returned loop.

The schedule assumes an eventually stable host, successful transitions and one active request per operation. It abstracts deferred replay, concrete identities, deadline arithmetic, delivery choices and remote effects. A result on this finite graph still needs a transfer argument before it can establish production progress.
