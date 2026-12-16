# Following the order through a payment

16 December 2026

Strip the contracts from [the payment task](../04-bench/exp4-payments/payout-v2.gamma). Which order gets approved? Is that the order that reaches the bank? What ends up in the ledger?

The [analysis](../compiler/src/verify/forward/lineage.rs) follows every construction through pure functions, saved state, variants and local bindings. It compares expressions over immutable arguments. In this task the same six-field order reaches all four operations. The permit is copied from a granted reply. The posting ID comes from either the post or the lookup. Those are source facts. Two occurrences of the same reply can still carry different values.

Across 22 bare implementations 63 of 78 top-level request arguments have stable expressions. This includes constants. Four more directly copy incoming data. The [controls](../04-bench/automatic/lineage.test.mjs) change a payee, a permit, one retry key and one cancellation target. A shared gross amount survives a change of payee, but the equality of the whole order disappears. The payment edits also produce different commands under replay.

If an author consistently uses the wrong account at every site, these equalities can all survive. A new program needs someone to say who is entitled to the money. In a subsequent release the previous implementation already gives us relationships worth protecting.
