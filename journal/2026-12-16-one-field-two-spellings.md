# One field, two spellings

16 December 2026

The first experiment with automatic induction produced a proof that a program never sends a lookup. An independent test made the program send one on the very first caller event.

The event declared `fee_bps`. A copy used `with { feeBps: 3 }`. The checker looked up fields on the surrounding state. When it had no fields, the update skipped checking entirely. The proof treated the two spellings as separate fields. The TypeScript program mapped both to the same property. The [SQLite control](../04-bench/automatic/bindings.test.mjs) starts at one and gets three with the correct spelling. The other spelling now fails to compile.

Worse, an inline reply carrying a live job could replace it with another job. The compiler accepted both the overwritten obligation and its replacement. A third case applied a record update to an integer, changing its runtime representation.

[The checker](../compiler/src/checker.rs) now keeps the resolved type and declared alias of each inline field. It checks the actual operand through local copies, validates constant refinements and rejects replacing a linear member of a reply or matched payload. The [controls](../compiler/src/ownership_tests.rs) include legal transfers of the original job. This is why we run failed proof attempts through the real program before accepting a new analysis.
