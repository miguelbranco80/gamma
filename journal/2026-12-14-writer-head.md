# Who gets the next receipt?

14 December 2026

The earlier payout and Writer models could both be right and leave this question unanswered. Suppose the ledger flushes two payments together. B's receipt arrives first. What makes A's receipt admissible afterward?

In the [composed model](../04-bench/exp3-embedding/README.md) that responsibility fits in one small field. The Writer has a head. When B completes, A's own task can stay exactly where it was. The shared head must advance to A in the same commit. Clearing it instead seems reasonable when reading only B's code. TLC caught the stranded suffix. The separate models had no such transition.

I also tried a [small proof](../04-bench/exp3-embedding/Writer.lean) of what consuming a receipt should do for an arbitrarily long list. Its statement is easier to read than the mechanics of checking it. It says exactly which entry leaves and which entries remain. It says nothing about who supplied the receipt or whether the host labeled it correctly.

That is a useful division of work. Keep the ordering rule small enough to prove once. Exercise it inside a concurrent application. Then try to break the association between a real receipt and the argument to the rule.
