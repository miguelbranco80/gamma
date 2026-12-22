# One missing restart was a decision

16 December 2026

The [survey of matching receipts](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-do-the-two-answers-always-agree) used to give us 66 comparisons for timeout and 65 for reopening. We had three observable differences in each. It was tempting to chase a better search strategy for that last restart.

In the [crate trial](../04-bench/auto-holdout/supply/README.md) one version of the machine goes directly from Booking to Stopped on loss of its worker. A search for two equivalent lookups cannot possibly complete that comparison. The handler never asks for a receipt. Every route in its checked plan ends at the same place without making a request. If even one alternative could issue a lookup the survey would keep the gap open.

I care more about what a reviewer sees. We [compare the recorded side of two runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-actions.test.mjs). Start with the same data, earlier steps, issued request and simulated record. On timeout the machine asks Pool for the receipt. On reopening it gives a terminal answer. The short report can say that without the author writing a rule about what to do. A business requirement is still needed to decide which answer is right.

The missing comparison stays missing. Counting it as an agreement would reward the very code that sidestepped the question.
