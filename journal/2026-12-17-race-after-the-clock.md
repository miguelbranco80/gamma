# Did readers now catch the wrong winner?

17 December 2026

We collected [twenty new reports](../04-bench/sprint/README.md#second-reading-at-1877d99) at `1877d99`. Each fresh reader received the same club rules and only the anonymous short reports. Gamma never saw the rules. Neither reader saw the original code, host controls, paired results or prior votes.

Both readers found all fourteen changes with known counterexamples. Neither flagged any of the six rewrites. They explained the newly visible faults with particular inputs. A clean first run of 10,000 milliseconds beats a second of 9,000 plus one missed gate. A program comparing the raw second run will choose the wrong attempt.

All twenty reviews still said analyzed. In paired mode thirteen changed, one was incompatible and six were preserved. The short reports now gave seventeen distinct texts with no departure sharing an answer with a matching edit. The [runner](../04-bench/sprint/replay.mjs) reproduced all 621 examples, including both host changes.

We already knew the mistakes while building the new checks. Extra lines can also help. Both readers left all six matching versions undecided and asked what happens to a queued score at restart. There is a real difference between recovering a pending request and recovering one already claimed by a dead worker. The report must make clear what the store knows at each point.
