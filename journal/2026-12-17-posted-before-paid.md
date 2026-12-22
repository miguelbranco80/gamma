# When did Posted become Paid?

17 December 2026

The bank can post a payment and lose the acknowledgment. A lookup may find the posting. Neither fact by itself means our ledger has an entry. The [caller view](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#has-the-bank-posted-or-has-the-ledger-confirmed) can legitimately show Posted, then Paid.

We were leaving four tables open because a local Writer participates later. The direct commit of a remote answer is still a boundary we can check. We now bind the actual peer, use the caller's scoped ticket and read back the unassigned local call. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-table-local.test.mjs) lose or redirect that call while leaving the displayed status intact. A correct label alone fails to establish the expected handoff.

Six public client journeys cover the two payout versions and three routes through the bank. After a restart, refusing the Writer's evidence leaves the call waiting. Accepting the checked delivery lets the ticket show Paid. In one pump we could already be on the next bank request before ordinary polling had a chance to see the earlier commit.

The 49-program audit gained four proved tables and twelve replayed histories. A Writer transaction can resume its caller before commit. Extending the same single-party proof directly across that boundary would miss the interesting behavior.
