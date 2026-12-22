# A count of zero is still a count

16 December 2026

We found the missing print comparison by following the value through `Some(stock)`. The solver generated a small job, then a stock report for exactly one ream. Both SQLite instances accepted the report. The old slip said ready and the new slip said short. With one extra ream both accepted the job. The [follow-up](../04-bench/auto-holdout/measure/after.json) reproduced all seven faults and the change to restocking. We had seen the failing case by then.

Representing a missing measurement took more care than representing a number. If a field holds `Option<Impossible>`, its content can never pass validation. The option can still be `None`. Applying the payload's refinement unconditionally would have erased the only valid branch. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/variants.test.mjs) put a division by zero on just that branch. They also check an error result, nested records, shadowed names and a failure that needs the largest safe integer.

This helps the proof as well as the search. For example, Gamma derived which of the two checks in payout must already have finished before the other one's success can take us to approval. The same program that closes the handles supplies these conditions. No change to the programming language was needed.
