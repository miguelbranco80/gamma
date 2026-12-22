# When do the two amounts disagree?

17 December 2026

On one simulated order compliance checked 1 and the bank received 100. That is enough to show the difference can happen. It leaves the reader guessing about other amounts and what happens on retry.

[Review now answers that narrower question](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-two-services-see-the-same-amount). In the edited payout, when both calls are queued in a fresh instance, the amounts differ exactly when `start.amount != 1`. Every payment send uses that immutable input and the compliance request uses a literal. One of the sends occurs after a lookup. A proof limited to the selected pair could miss it. We check every construction using the same build’s scalar and request projections.

I also ran [an independent SQLite comparison](../04-bench/automatic/original-amounts.mjs) with six starting amounts, both check orders and early approval, late approval or cancellation. Across four versions 48 of 144 starts cancelled without a payment. All 288 comparisons agreed with the expected condition, including retries. Changing a less common branch or the retry argument in a separate packing example removed the general claim.

An inspection of three pieces before packing an entire batch can be deliberate. Inferring equality as a requirement from matching field names would reject that useful program. For payout the existing owner rule can stop the wrong send, including when the bank never gets called.
