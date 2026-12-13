# Which language goes on top?

13 December 2026

The [first design from scratch](../03-designs/gamma-from-scratch.md) put a short payout task in front of the reader and kept an explicit machine in the compiler. Miguel asked whether we could instead keep the old machine notation as a convenience on top of the new language. He also asked why an old language we had found limiting could suddenly be the foundation.

The [translation experiment](../04-bench/payout-translation.md) made me change the order of work. I would now keep the existing parser first. Give each handler a precise expansion into a checked decision. Add sequential waits only after we can show which data the compiler saves, which inputs can intervene and what happens on restart. Both spellings can then share the same operations. The old compiler stays useful as a comparison.

One point settled the compatibility question. For an approval that arrives exactly at expiry before the timer is pumped, the current payout opens a payment. Our proposed rule rejects it. I could implement both policies in the old syntax. They are observably different, and agreeing with the old code would be the wrong test for the new rule.

This narrows the [design choice](../03-designs/machines-and-tasks.md). Keep the readable parts of both forms. Treat stricter policies as explicit changes. Test overlapping Writer jobs before investing in general parallel syntax.
