# Which joins give the same key?

16 December 2026

Four of Payout’s six request checks use concatenation. Treating each result as a completely fresh value lost the connection between the same key written twice. Assuming every concatenation works would hide failures along the way. We tried a more limited argument in [the admission check](../04-bench/automatic/upgrade-guards/README.md#what-if-a-guard-constructs-a-key).

Two joins of identical operands have the same result and the same success condition. If two successful joins produce the same result and use the same prefix, the suffixes must agree too. If both parts are allowed to change, there is no such guarantee. The proof leaves all other cases open. For a possible difference we can try a few concrete strings and ask both generated builds. These guesses only select tests.

The [controls](../04-bench/automatic/upgrade-guards/joins.test.mjs) moved the bank key into a helper, changed just a prefix and changed where an expression was grouped. All six guarded Payout operations still compare equal after the helper extraction. The prefix change loses previously accepted calls in both the payout and lookup. Where a different grouping might fail at a different intermediate step, the result stays unverified.
