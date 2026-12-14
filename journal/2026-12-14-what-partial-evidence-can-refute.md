# What partial evidence can refute

I gave the [auditor](../runtime/src/outcome.ts) two different `Paid` receipts for the same order and no bank rows. With a partial statement it reported `inconclusive`. That already blocked the build, but it missed a contradiction. A single authorized commit cannot explain those two receipts.

The auditor now compares repeated confirmations and checks the caller's result against the permitted shape before all rows arrive. A receipt shared between two orders contradicts the rule. A visible debit carrying the reported receipt and a different payee also contradicts the order, even when the operation link is absent. Matching an unattributed row alone can never turn the verdict green.

[Two independent controls](../04-bench/outcome-controls.test.mjs) now run in CI. The first enumerates 31,250 small histories of two orders. They vary attribution, missing rows, customer and amount, receipts, caller results and completeness. A direct ledger comparison and the auditor agreed on four matches, 29,688 violations and 1,558 inconclusive histories. The second checks all three-state graphs with one absent, read or write edge per ordered pair. Transitive closure agreed with the verifier's traversal in 236,196 combinations of graph, initial state, initial write and recipient mode.

These are finite tests of the two algorithms. The graph check starts with the extracted routes and cannot establish that the compiler extracted the right ones. The source mutations still matter.
