# When two offers disagree

16 December 2026

The first print desk report told us the deadline. I still had to read the helper to know whether to expect the cheaper printer or the faster one. Changing just that priority matters as much to a customer as missing an alarm.

[Ask the same decision three times](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-offer-gets-chosen). Can each quote win on its own? If so, which one survives when both are present? Using the whole quote matters. A decision that takes the cheaper price and the other ticket should fail the check, even when both offers cost the same. The last solver question looks for any exception. Earlier questions insist on decisions that distinguish the priorities. Then we ask SQLite to show the conflict and the tie.

We tried the trick on a [radio selector](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/choice-matrix.test.mjs) with no booking request at all. All 96 orders and directions, including both tie preferences, agreed with a separate comparator over 2,016 runs.

One subtle failure survived the most convincing rule. If both replies update the same slot the rule can be perfectly true and irrelevant. The [fresh instance check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/empty-slots.test.mjs) found the other slot permanently empty. In this case I want that finding on the first screen. We still need the reader to tell us whether price should come first.
