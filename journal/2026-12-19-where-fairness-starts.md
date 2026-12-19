# Where fairness starts

19 December 2026

[Payout](../04-bench/exp4-payments/payout-v2.gamma) can leave Posting and [Writer](../04-bench/exp4-payments/writer.gamma) can reach Watching, both on schedule, while the published answer never comes. On the other hand, assuming that every local answer arrives can make a caller look good without ever reading its worker.

I gave the [new TLA+ model](../compiler/bin/core/Linked.tla.in) two caller addresses, one worker and a common restart. Each endpoint still has its own actions. The caller can no longer choose to receive an answer alone. I checked the same two schedules against an independent graph product. In my run they agreed on 3,698 states and 16,369 labelled transitions for payments, 2,231 and 9,537 for [Git](../04-bench/exp5-publish/publish.gamma).

Under weak fairness of scheduling, both workers can pick up their batch and leave it unanswered. I tried adding strong fairness of successful publication. If a publication becomes possible infinitely often, it must happen infinitely often. Writer now answers. The indexer still has a counterexample. It can receive timeouts reading the current revision forever, before a publication becomes possible.

This second test is a way to inspect an assumption. Data abstraction can make a successful reply look available in many more states than it would be in reality. If the worker's write never arrived at storage, a matching receipt may never exist. Even a correct scheduler and a truthful service can leave the caller waiting.

[Changing the premise](../04-bench/automatic/core-linked.test.mjs) without changing a single graph edge broke the independent verdict comparison. The graph is only half of a progress check.
