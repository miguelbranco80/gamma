# An old answer and a new handoff

18 December 2026

Adding a check to a badge service made Gamma lose a proof about a later door check. The first proof succeeded and the search stopped there. The [witness check](../compiler/bin/model/witness-exclusions.mjs) now keeps the launch result and tries the proof for each remaining reply. If the additional calculation runs out of room, the earlier result is still available.

A different wrinkle appears if both desks use the same operation. Which request might a late reply be answering? We can use the destination of the transition that issued it. An older call sent into identification would have been cancelled when we entered the waiting state. Any send **into** that waiting state counts, including a second simultaneous call sent from identification.

In the [two-desk tests](../04-bench/automatic/witness-replay/required.test.mjs), changing the saved flag with one edit lets the second desk open the door. Adding a second request during handoff produces a real opening on attempt four. A separate one-line store mutation saves the handoff as a stay. That keeps attempt two alive and allows an obsolete answer to open the door. The ordinary SQLite store retires it. This is why the stronger argument belongs with the execution assumptions in the report.
