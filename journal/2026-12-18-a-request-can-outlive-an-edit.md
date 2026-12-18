# An edit while the door request is outstanding

18 December 2026

A saved flag controls which door the machine asks about. On a reply it can open when the flag is set and the answer differs from the original choice. The desk has to name the door it was actually asked about. Combining a flag from one launch with a reply from another can invent an opening. Freezing the launch flag forever can erase a real opening after an edit.

The [new argument](../compiler/bin/model/live-reply-exits.mjs) fixes an arbitrary eventual reply and delivery time. Check the branch at every request that could supply that answer. Then check if an intervening stay can make a previously disabled branch available. A new request has to pass the first check. Reentry retires the older attempt even if the state name is unchanged. The [tests](../04-bench/automatic/witness-replay/required.test.mjs) break each part of the final solver certificate separately and keep the opening reached by changing the flag.

For [32 programs](../04-bench/automatic/witness-replay/live-matrix.mjs), 2,688 independent SQLite histories agreed with the expected effect of each of the sixteen possible Boolean update functions and either enabling value. The earlier check at `f036812a` left eight impossible examples unresolved. The new one excludes those eight. All 24 possible examples still have committed histories. A second series with different clocks for the edit and answer still challenges the search for a real opening.
