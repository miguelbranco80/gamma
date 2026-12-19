# Which end promised an answer?

19 December 2026

The [payment task](../04-bench/exp4-payments/payout-v2.gamma) promises progress out of `Posting`. The [Writer](../04-bench/exp4-payments/writer.gamma) promises to start watching. Both model checks pass. A watching worker can time out repeatedly and leave an assigned caller waiting. The new `model/drain` question exposes that difference at either end of a local port.

A caller retains one ticket across reopen. It gets no lease, transport recovery or timeout. On a real successful answer we check the identity of the waiting route, the preserved request and the published value. [Changing any of them](../04-bench/automatic/core-callers.test.mjs) broke the history comparison at the corresponding caller commit.

In the [publisher](../04-bench/exp5-publish/publish.gamma), `fair Catalog.publish` is explicit. The checker first examines a schedule allowing indefinite waiting. It then repeats the check assuming a continuously enabled answer eventually occurs. `Committing ~> Returned` fails in the first and holds in the second. Even with that assumption, termination from every start fails. Earlier object inspection can time out repeatedly.

The two checks have exactly the same transition graph. Removing the fairness condition from just the second TLA+ specification changed the verdict and the independent graph check caught it. Neither endpoint supplies a proof of the host's flush policy, the receipt authority or the other endpoint's eventual success.
