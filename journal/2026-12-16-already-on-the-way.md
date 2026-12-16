# What can an empty lookup rule out?

16 December 2026

A service can answer a lookup correctly while an earlier request is still on its way. Gamma’s automatic recovery check found a sequence that queues a second opening after an empty reply. That is a useful question about the code. It still needs a model of the recipient to count real openings.

The [locker experiment](../04-bench/auto-holdout/field/pickup/README.md) gives the recipient an unrelated lease on the very same bay. It looks up the requested lease in SQLite. When the original command has already committed, the normal lookup returns the original slip. A version that sends the parcel in place of the lease misses the opening. Deliberately changing the adapter’s own SQL parameter breaks the control too.

In another schedule we hold back the first opening until after the empty lookup. Two different attempts arrive and commit two rows. A unique lease index limits them to one. A third version displays cancellation even as the late opening arrives. None of these runs needs a duplicate delivery of a single attempt.

The [tests](../04-bench/auto-holdout/field/pickup/keyed.test.mjs) hold the two assumptions apart. Gamma can recover the request and inspect a retry. The locker determines what identifies the same business action and what a lookup can exclude.
