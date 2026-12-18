# One hard comparison hid another

18 December 2026

The scalar plan can deliberately include both branches of a test it cannot express. That is useful for ruling out some bad outcomes. A result that holds across both branches still holds on the real choice. But we cannot demand that the deliberately enlarged plan always choose the exact source exit.

We previously used the list of gaps for the entire program to make that decision. A word comparison in one handler could silently remove an independent check of a number in another. Using the source line to identify the troublesome test would also have been too coarse. The [regression](../04-bench/automatic/guard-source.test.mjs) puts the two handlers on one line. The plan now carries the qualification on the handler whose choices it enlarged. Changing just the numeric projection from greater than ten to at least ten fails at ten.

A second control uses `Some`, `None`, `Ok` and `Err` as the four alternatives of a single named choice. The spelling of a tag cannot tell the checker whether it belongs to a built-in option, a result or a declaration in this program. The independent evaluator now consults the declared flags before interpreting the name.

Both fixes recover checks without asking for another annotation.
