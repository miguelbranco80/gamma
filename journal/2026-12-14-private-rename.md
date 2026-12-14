# Rename a checkpoint without editing the promise

[Payout](../04-bench/exp4-payments/promises.json) has a slightly awkward promise. A legacy client must see `Pending` when the bank has posted but the ledger is still catching up. A newer client can already see `Posted` with the bank reference. Both must later see the same posting.

We ran [the public observer](../compiler/README.md#checking-the-public-promise) against both payment releases and the [publisher](../04-bench/exp5-publish/promises.json). We renamed `Recording` and `Committing` in disposable copies. The public tables stayed byte-for-byte identical. Both edits passed. They say nothing about migrating a saved row with the old name. That still needs the release check.

Reporting `Declined` to just the legacy client after a successful payment produced a four-event witness. Approval, posting and recording were all successful. The observer also rejected proceeding after a denial, publishing missing bytes, reversing a publication decision and reporting an unrelated revision.

There is a cost. Someone must review a second description of the public behavior. In this version the table commits to the next public operation as well as the client view. It can reject a harmless change of integration order. Two concrete orders also leave large holes. A fee fault starting at 20,001 passed both examples and returned 201 instead of 200 on the very next input. That [control](../04-bench/observations.test.mjs) keeps the need for calculation proofs visible.
