# Giving a handle a name

I was about to write a payout invariant that asks whether every live check still has a request. I first tried a harmless edit to [the original payout](../04-bench/exp2-payout/payout.gamma). I wrote `let reserved = Some(bh)` and put `reserved` in the initial budget field. The checker accepted the program. The compiler generated `lin_budget = FALSE`. The inline form had generated `TRUE`.

The old model exporter searched for a constructor at the assignment site. It treated an absent constructor in the initial state as an empty slot. That could remove the very obligation a contract was about to inspect.

[The projection](../compiler/src/projection.rs) now follows the tag through the checked decision using the same lexical environments as the drain destination. I compared the entire generated payout model before and after extracting the name. The files now match byte for byte. A second test swaps two equally typed optional fields. The program type checks, but model generation reports `E0812` for each transfer. Silently treating the swap as two unchanged fields would give the wrong answer.

This still tracks one live bit per field. It cannot distinguish two jobs of the same type with different identifiers. The test for a disappearing sibling needs evidence from SQLite as well.
