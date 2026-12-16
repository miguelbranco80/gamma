# Two inputs in one label

16 December 2026

The [last example](2026-12-16-changing-the-same-input-twice.md) needed `x` and `y` together. Changing one while holding the other fixed failed. The compiler already records the structure of appends and the literal in an equality. A [bounded search](../compiler/bin/model/text-splits.mjs) can try several partitions of the target and use the same slice wherever one source variable reappears.

The first proposal for `x + "/" + y + "/" + x` reproduced the violation in SQLite. I moved the two inputs apart. Now one came from startup and was saved for a later event. Following a direct copy back to the original argument was enough. Then a service sent both fields in a record. The rule on that reply still blocked the example when it rejected one specific field.

I compared the partitions with an independent enumeration across nine patterns and all 31 binary strings up to length four. The 279 sets agreed. The [controls](../04-bench/automatic/witness-replay/repeated.test.mjs) also exercise an ambiguous target that exhausts the answer budget. All results from this pass are guesses until the original predicate holds on a committed history.

One extra formatting step before saving the first field still hides a violation that we can reproduce manually. Solving a particular string equation and finding a whole execution remain different questions.
