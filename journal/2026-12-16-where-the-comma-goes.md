# Where the comma goes

16 December 2026

The [Pi example](../04-bench/exp7-pi/proposal.gamma) remembers two reviewed items and sends a description later. If one client reviewed `A` and `B,C` and the other reviewed `A,B` and `C`, each gets `after:A,B,C`. The [experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/text-assemblies.test.mjs) found the same request in two guarded SQLite executions and checked that a timeout preserved the ambiguity at lookup. Another test kept the text equal and the full requests different. A guard rejecting a proposed pair removed the evidence.

Payout has the converse property. Its bank key has a fixed prefix around one request identifier. Both cancellation identifiers have fixed suffixes. Even repeating the identifier a fixed number of times preserves it, since the total length determines the length of the unknown part. That observation will be useful when comparing two histories with equal lookups.

[Two small Lean results](../04-bench/automatic/TextAssembly.lean) checked the algebra with no reported axioms. They assume the program actually constructs the extracted expressions. The experiments still have to establish which values the program accepts. Where a string loses the split we ask what the recipient needs from it.
