# Can the witness run?

16 December 2026

A human asks whether a tie can happen. A model can exhibit a path even when no input selects it. Source exclusions address one side of that problem. What positive evidence can Gamma produce without asking for another script?

I used the existing witness as the question and TLC's answer as a suggestion for an event order. The generated decision code searches for inputs. The ordinary build must then commit the path and satisfy the entire original formula on the saved result. Public labels may be shared. When TLC chose an impossible state with the answer “done”, a different real history still justified “done”. A separate request for the impossible state failed.

The first [experiment](../04-bench/automatic/witness-replay/README.md) reproduced 26 of 35 witnesses. It missed two races and had no driver for seven local paths. Changing the timeout rule would have hidden the interesting part. An abandoned read can be reclaimed while its sibling remains live. The second generation has its own deadline. Both timeout orders ran without changing the clock rule.

For local work the [two-caller harness](../compiler/bin/model/writer-batch.mjs) already checked real queue assignments, received subjects and the resumed task. Reusing it supplied seven more histories without inventing a local answer. In the publisher, both accepted and rejected answers reached the same terminal tag. The recorded answer and public view distinguish them.

All 35 paths across 13 programs now have a committed example. The fifth payout request still needs four retry timers. One sample cannot constrain other executions, confirm a recipient commit or tell us that five is the intended maximum.

The [controls](../04-bench/automatic/witness-replay/probe.test.mjs) include a real execution that sampling missed. A test supplies that value after the CLI finishes. A search miss stays visible and does not reject the build. Only an independent refutation can do that. Both public commands now offer this distinction on the questions an author already wrote.

The follow-up covers the last Boolean observations allowed in a witness. A [separate reader](../compiler/bin/model/witness-handles.mjs) takes the names of linear types from source. It walks the generated schema and actual stored payload to observe `linear_live` and `holds`. It does not reuse a TLA+ occupancy bit. Moving a handle, closing it, or storing a handle called `None` inside `Some` all have positive controls. Removing just the saved handle from a valid state fails the original formula.
