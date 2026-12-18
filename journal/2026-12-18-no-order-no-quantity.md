# No order, no quantity

18 December 2026

A check on a missing value can erase the very input we want to test. Consider an optional order. A full order carries a positive quantity, a standby order carries none and the order itself can be absent. Requiring a quantity in all cases would let the translator hide a disagreement when the order is absent.

The [source comparison](../compiler/bin/model/guard-reference.mjs) now follows `match` on stored values and handler inputs. It gives each arm a fresh scope. Check that exactly one named alternative is present only under its parent. Restrict a refined field only in the selected payload. The [tests](../04-bench/automatic/guard-source.test.mjs) use an actual missing order, a standby order and both sides of a threshold. A separate alteration tests Payout's first pending flag twice instead of reading its second one.

A nested field in Writer exposed a limit of our first traversal. A name for an amount used up one of the four available levels for record fields. Counting aliases separately brings the second payment into the comparison.

This checks 102 of 106 branching handlers in the shipped inputs and 517 of 540 in the historical plans. The other cases compute alternatives in a helper, use an expression match or involve a text operation. Picking the correct exit still says nothing about whether the values written there were right.
