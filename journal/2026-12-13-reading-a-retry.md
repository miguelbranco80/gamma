# 2026-12-13 — Can we read a retry?

The reaction to the [first dependent retry signature](../03-designs/gamma-payout-protocol.md#2-index-the-next-legal-move) was immediate. The person deciding what the payment should do could not tell what the declaration meant. Explaining the quantities, proof fields and indices made sense afterwards. That sequence is backwards for a review.

Two rewrites helped. One put preconditions above a familiar function. The other listed the fields to preserve and change in a transition. Neither said what happened when the timer fired after expiry. A precondition can forbid calling a function. A guard can disable a transition. A customer still needs a decision.

That gave us a better starting point for the [three language designs](../03-designs/payout-languages/README.md). Wake a worker exactly at the deadline and ask what happens next. Then ask which line establishes that, whose job it is to check the clock again, and which assumption prevents a late packet from posting.

There are two choices here. We can change the programming notation, and we can change what establishes correctness underneath it. Keeping those decisions separate lets us consider a powerful formal foundation without requiring every application reviewer to read it. The stronger claim, that the complexity can actually stay hidden during ordinary changes, still needs evidence.
