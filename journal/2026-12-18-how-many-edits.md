# How many edits before the reply?

18 December 2026

The model can show a request followed by a successful answer. The executable code can require an exact number of edits between them. In the [counter test](../04-bench/automatic/witness-replay/required.test.mjs), the answer must arrive at one millisecond with a saved count of five. A six-step joint search cannot fit startup, the five edits and the answer.

The [additional search](../compiler/bin/model/witness-repeat.mjs) chooses a short path from issuing a request to answering it. If one caller event updates saved data in place without sending anything, try different numbers of that event. Each occurrence gets its own input and clock. An initial solver pass selects possible lengths. The remaining assignments, paths, decisions and actual SQLite executions still come out of the same budget. The ordinary short search has priority.

Four edits still work in the previous search. Five now give a complete replay, including the matching live claim. A policy forbidding edits still defeats the example. At 31 edits an independent SQLite run opens the door, while Gamma correctly leaves the example unconfirmed. That history would need 33 steps against a limit of 32.
