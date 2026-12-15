# Can I ask again?

The original safety rule still passed when I replaced the recheck handler
with `stay NeedsReview`. There was no second debit, no unauthorized lookup
and no dishonest receipt. That is a perfectly consistent answer to the
question the owner had asked.

I added [`--require Resume_Recheck`](../compiler/README.md#checking-a-business-outcome).
It requires the named event to issue the lookup in every sampled waiting
state. It follows the other half of the loop too. A matching receipt
must confirm and either negative answer must leave the caller able to ask
again. This runs over the sampled decisions before restricting them to a
particular history of bank commits. It can refuse a branch that a recipient
could never reach.

[The additional run](../compiler/bin/model/outcome-witness.mjs) starts with
one write still in transit. I inspected the SQLite snapshots independently.
The bank was empty with the original claim dispatched. It was still empty
after the first replacement worker settled two reads. The original write
arrived while that worker was offline. The last worker read the receipt
and finished with one bank row. The [archive checks](../scripts/verify-outcomes.mjs)
now compare the boots, outbox, intermediate states and bank contents. A
terminal flag while waiting, an early row and a missing last restart each
invalidate the evidence.

This leaves the decision with the owner. The small program that hands over
permanently still passes its own safety checks. The stronger command requires
a path back, without assuming a human will arrive.
