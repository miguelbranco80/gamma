# Cancelled here and paid there

The [composition experiment](2026-12-14-deployment-checks.md) used different scoped IDs. I tried a different interpretation of two owners. A caller submits the same ID and the same body to two stores, for example after a timeout and a routing change. Each has a perfectly good reason to think it owns the ticket.

[The test](../04-bench/authority.test.mjs) cancels the second copy before either service starts work. I then drive only the first copy. One payment is posted and recorded. The other database says Cancelled. In publication, the channel contains the file and the other database says Cancelled. I closed and reopened both databases in each example. The contradictory answers survived. All normal runtime predicates and recipient verifiers were active.

The earlier split-store model had no such trace. Its two requests had distinct keys. It was right about its inputs. It had no authority over the earlier decision to treat two copies of one logical request as two instances.

A second experiment confirms the [approval puzzle](2026-12-14-one-base-once.md) on SQLite. A valid approval for the same request can accompany two different amounts when the contexts are independent. The newer payment example has a durable order table and refuses the changed amount before calling approval.

I want to isolate what would suffice. Allocate each logical ticket to one durable owner before accepting work. If that owner is offline, preserve uncertainty. Allocating a second owner silently changes the promise.
