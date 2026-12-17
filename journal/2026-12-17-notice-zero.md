# Did the comparison catch the mistake the shop cares about?

17 December 2026

The [recall trial](../04-bench/exp9-field-recalls/README.md#what-a-reader-could-tell-at-b61e3e2) finished its 68 reviews at `b61e3e2` before we scored against the answer key. Every single program received `ANALYZED`. With yesterday’s code the checker found all 17 departures, including two policy decisions, and proved three of the five harmless rewrites equal on fresh starts.

Then we looked at the numbers in the [replays](../04-bench/exp9-field-recalls/readers-b61e3e2.json). A shop that accepts a repeat might issue two orders for the same notice. The example that distinguished the programs was the *first* notice, numbered zero. Gamma accepts zero. This shop never sends it. Two examples of dropping buffered notices used the same number twice. A dropped duplicate tells the reviewer little about the loss of a new order. The separate shop histories expose both mistakes.

Two fresh agent readers of each format agreed on every candidate in their group. Both source readers judged all 22 correctly. The single short review let each reader call four mistakes. Decisions got ten departures, the full review fifteen. The pair summary gave thirteen departures and three refactors in 119 lines across the entire set.

Reader skill cannot recover omitted information. Nine edits, including harmless rewrites and wrong tickets, had byte-identical decision views. Show what happens on both successful replies, then follow the queue as a move and another notice arrive in either order. Keep the original program and its positive-number rule separate. We have no timing data from humans.
