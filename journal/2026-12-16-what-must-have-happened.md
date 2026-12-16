# What must have happened first?

16 December 2026

All of [full payout](../04-bench/exp2-payout/payout.gamma)'s modeled bank requests follow an approval, a budget pass and a compliance pass. The immediate trigger can be a retry timer. The final `Paid` state can follow either a direct answer or a successful lookup. These relationships are visible without naming a single event in an assertion.

At a merge in the [control graph](../compiler/src/verify/coverage/automatic/history.rs) keep only handlers shared by all incoming paths. Do the same for operations queued in earlier decisions. An ignored reply and an arrival in a deferred queue count for neither. Requests committed in one decision are peers. The [file example](../04-bench/automatic/history.test.mjs) keeps the write exactly as written and adds a way to bypass an unlock. The required unlock disappears. A second implementation on tiny graphs checked the intersection by remembering every distinct history.

In the stripped corpus 25 of 51 reached operations have a required handler. Three models carry linear obligations. Each admits an infinite path with a nonzero obligation count, despite having a path back to zero from every state.

The results concern the control graph. Repeated jobs can have the same handler names. An answer that was once seen need not justify today's request. We still need the data relationships and the identity of a specific attempt.
