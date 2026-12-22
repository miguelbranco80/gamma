# Why did the parcel check roll back after Ready?

17 December 2026

I replaced `Ready => resume parcel` with `Ready => resume operation` in
the [starter](../compiler/starter/main.gamma). Both values have the right
type. At `2fd36b2` the one-file review said `ANALYZED`. It showed the
outgoing value but left me to spot that the parcel guard and the next
request disagreed.

At one actual claim the [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/blocked-reply-proof.mjs)
fixes the stored request, state and start values. It leaves the reply
payload and delivery clock free. For that answer tag it checks every
exit. Here the incoming `Ready` passes and the next request cannot pass.
The transaction also rolls back settlement of the check. The edited
program now returns `REVIEW`. The original remains `ANALYZED`. Choosing
a parcel equal to the operation lets even the edited program succeed.

Reopening the [store](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/blocked-reply-run.mjs)
reissued this read. A second response met the same refusal. In a
write example the interrupted attempt took a distinct recovery route.
[Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/blocked-reply-controls.test.mjs) changed
the host on the second boot and exercised stale answers.

All 20 focused tests passed. Five of 53 current programs had eligible
handlers, with no rejection found there. The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-valid-reply-still-leave-its-request-unsettled)
does not cover all handoffs. The proof applies to a concrete unchanged
checkpoint. Other replies can still work.
