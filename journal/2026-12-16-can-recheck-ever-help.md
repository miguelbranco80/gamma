# Can Recheck ever help?

16 December 2026

The graph shows a route from `NeedsReview` back to `Checking`. A person can see `Recheck` is handled. What if no possible argument can help? We changed the small [payout](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-exits.test.mjs) to accept a split in whole cents. At two cents, submitting one cent works. At one cent the very same call does nothing. Trying other values would leave the original question open.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-exits.mjs) combines a real guarded SQLite checkpoint with an argument over every future caller action. If every call keeps a condition true and cannot start work or change tags under that condition, another call cannot help. Reaching the checkpoint matters. A blocked submission and an incorrect timeout invalidate tempting examples. The result still permits notifications and updates to stored fields.

Across 243 independent starts, 90 could never finish through calls. In 36 the stored number could still change. A different set of 72 needed multiple calls to finish. The proof distinguished both. Another example needed a change to a single field in an earlier image description, before a lost save. After that change the same `CheckAgain` either issues a lookup or can never do so.

A closed wait can be deliberate. The report should identify the actual case and a working alternative when available.
