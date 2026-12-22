# Can a shorter condition change the answer?

17 December 2026

Both groups reading the [depot](../04-bench/depot/README.md#read-the-third-count-rule-in-order) raised the same issue. A correct comparison was hard to find inside several nested choices. The reader had to work out which earlier conditions must have failed before deciding what a third counter could do.

The [renderer](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/guard-labels.mjs) now tries to shorten wide rows in order. A comparison can be true, false or unavailable. An absent second vote must never make the text behave as though a test returned false. Up to ten independent tests, the printer checks every combination of those three outcomes. It keeps the full text when it cannot establish the ordered version.

For a separate check I ran `node 04-bench/depot/labels.mjs --edits`. The [reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/depot/labels.mjs) parses the resulting text independently of the printer. It replays the order in Z3, including optional payload reads and the range of every evaluated sum. All 147 original rows were satisfiable in that check. No changed selection was possible. Five small changes to the displayed text all produced differences.

The conditions totalled 9,822 characters, down from 39,490. I reran 86 focused tests. The reader applies to this vocabulary. A shorter condition can still confuse a human. The earlier reader results remain frozen.
