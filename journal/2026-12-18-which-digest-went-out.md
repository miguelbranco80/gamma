# Which digest went out?

18 December 2026

In Archive a successful read of the public digest after `Stored` gives the digest supplied at launch. This is a perfectly useful theorem. It can leave out the most interesting fact about the transaction.

I took out the contracts and [ran the one-file review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-the-receipt-names-a-different-file). In the first SQLite history the write handed the adapter `"input-0"` and accepted `Stored("input-1")`. In the second the write timed out, the lookup requested `"input-0"` and the answer was `Found("input-1")`. Both histories archived the file and showed `"input-0"`. A separate host with distinct values for the ticket, file contents and two digests reproduced both outcomes, this time using an unavailable service to trigger the lookup.

The full review already contained two possible answers. Joining those answers to an arbitrary example request would have been misleading. Even the ticket and digest happened to be equal in this sample. I kept the actual handoff on the display replay and required a unique request field proved equal to the same immutable argument.

Together with [the two waiting callers](2026-12-18-the-cup-and-the-vase.md), all five questions left by our earlier comparison now have concrete examples on first releases. We used the previous requirements to score this result. They are still a useful way to say what must hold.
