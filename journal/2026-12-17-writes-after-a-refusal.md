# A later write can belong to the next round

17 December 2026

After [sharing inputs between checks](2026-12-17-let-the-checks-share-inputs.md),
we still lacked a write example for 93 of 467 questions in the historical
exchange audit. All 93 had already ruled out a surviving earlier write.
That tells us nothing about whether the program can queue a new one.

In 23 versions of the print desk the same four inputs were missing.
We tried [inserting an input](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-booking-follow-a-refusal)
into a run that reached the write. Even the version requiring both
offers could book after a refusal. A revision requested two fresh
offers before the alarm. A separate replay through the public SQLite
store checked 662 executions in the new pairs, including the identities
of the replacement requests. Removing one reissue lost the example.

The final question was whether a French subtitle lookup could queue
the write in its own handler. Answering English first cancelled that
lookup. Answering French first let English queue the write later.
The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-input.test.mjs) now separates
those two scopes. Replacing entry with a stay restored both orderings.

The audit now has 466 examples, including 443 rows with differing
writes, and one exclusion for a single decision. The original 374
examples stayed unchanged. There were still 767 open field comparisons.
Showing that a write can happen leaves questions about its data, and
the owner still decides which histories should be allowed.
