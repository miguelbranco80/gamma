# How many paint-shop mistakes could a reader see?

17 December 2026

We held the reviewer at `2aff719`, the revision that let both new readers identify eleven departures at the radio station. Two other AI readers saw only the [paint shop's brief](../04-bench/tint/BRIEF.md) and twenty anonymous short reviews. We froze the [reports and ballots](../04-bench/tint/2aff719.json) before opening the observations.

Both readers found seven of thirteen departures, with no other flags. They could see that a meter answer for the wrong chip led to sign-off, and that acting on a buffered release could release the batch early. Neither could say which stage let a second scan through. The other six mistakes produced exactly the same report as six matching edits. All twenty single-file checks returned `ANALYZED`. Comparing with the original exposed eleven changes and two incompatibilities. For seven edits that matched the examples, the checker proved four, left two unverified and asked for review on one.

The [misses](../04-bench/tint/reading.md) call for different work. In the full evidence the solver already distinguishes `<` from `≤` on a maximum and knows which code authorizes release. The short review loses both. An omitted optional board field and the actual limits of an input need separate checks. We now use the [same capture and scoring code](../04-bench/reading.py) for the two applications so the comparison can be repeated without transferring old judgments.
