# Did the worker actually start the request?

16 December 2026

A queue row with a later cutoff tells us the worker has extra time. Will the actual driver exploit it? [The additional run](../compiler/bin/model/issue-pump.mjs) reconstructs the same inputs on a fresh SQLite database. It needs a single outstanding request and no competing timer due. At the earlier saved date the worker can hand the request to a test adapter. If the queue time already reached the cutoff it tries a pump immediately instead.

In the [parcel locker](../04-bench/auto-holdout/field/pickup/README.md) an edit let attempt 2 through at 60,000 milliseconds with a cutoff of 60,001. In the podcast example both reply orders let attempt 3 through at 12,000 with a cutoff of 12,001. The two edits that merely admitted the final input at expiry had a different result. The same attempt settled with Expired before any handoff.

[Changing the lease or adapter payload alone](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/issue-cutoffs.test.mjs) makes this evidence fail. I want the report to name the strongest observation it has. This is stronger than a calculation about a date. We have still learned nothing about the recipient applying a command.
