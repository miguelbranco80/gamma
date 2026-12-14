# Two identical statements

I first asked whether comparing the committed records with the authorized payments would catch a wrong ID. The obvious test passed. The altered request had gone to an ID nobody had authorized.

Then I gave two payments the same price. In one run I processed B and then A. In the other I processed A and then B, but swapped the IDs in the adapter after Gamma had checked them. The two [bank statements](../04-bench/exp8-outcomes/README.md#can-the-bank-statement-alone-be-enough) were identical once I removed the independent link to each operation. Even the receipt numbers matched in order.

A separate association with the original authorization exposed both changes. I then discovered a second source of evidence. With that link still absent, I could compare each receipt returned to the caller with the corresponding bank entry. The swapped run contradicted both promises. Without those answers the evidence really was insufficient.

The [same audit](../04-bench/exp8-outcomes/audit.mjs) detected the blind Pi retry, two rows written by one database trigger, and two Gamma jobs acting on the same instruction. It left a pre-write crash followed by a missing receipt unresolved. A negative observation at one instant cannot promise that a delayed command will never arrive.
