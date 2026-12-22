# A decision can agree and still book the wrong quote

18 December 2026

We closed the last four kinds of source choice in this collection. The scheduler uses a default when the caller omits a duration. The depot returns a vote. Dispatch filters two quotes, chooses an option and matches on it. Payout compares assembled text before returning approval. For that comparison we gave every copy of the concatenation the same arbitrary function. We assumed no particular answer.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-choices-did-we-compare) checked all 646 branching handlers in the standard scalar plans. We replayed the certificates and inverted all 1,586 exits, one at a time. Each inversion failed. An independent test exposed a flaw in the count. Repeating the first source row could count it twice while hiding an error in the second. Require a one-to-one match. The counts stayed the same on the real plans.

A new, valid machine supplied an unrelated `Option<Int>` through an alias. The original projection omitted this field. The new traversal found it and then rejected the entire review. We now leave that comparison open pending support for the alias. The [controls](../04-bench/automatic/guard-source.test.mjs) retain this case.

The count measures one question. If two valid quotes exist, choosing the cheaper or the dearer can lead to the same booking exit. We still need a separate comparison of what was booked.
