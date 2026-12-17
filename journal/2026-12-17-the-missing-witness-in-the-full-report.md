# Could a new reader now find the missing witness?

17 December 2026

Two fresh AI readers each got the depot brief and twenty anonymous full reports from `e6131ec`. The [earlier long reports](../04-bench/depot/README.md#which-vote-did-four-readers-miss) had left one wrong witness indistinguishable from four matching edits. In the [repeat](../04-bench/depot/README.md#could-two-new-readers-identify-the-witness), both readers found all fourteen departures, including the witness. Both accepted the other six at the declared program boundary. Votes and report hashes were sealed before scoring. This result predates the explicit whole-record check in `f7ccecd`.

The hard part for both readers was collecting the instructions, replies and actual decision rules from distant parts of each report. A shorter guard helps, but each report still takes at least 166 lines. One reader mistook the output directory named `audit` for an empty section headed “Evidence audit”. Human review effort remains unmeasured.

I also repeated the [two-source check](../04-bench/depot/compare.mjs) in both directions. Twelve fresh comparisons proved equivalent. Twenty-eight stayed unverified by that pass. All twenty-eight had an actual replay difference, including one independent upgrade rejection. My first assertion only looked for a hit in the ordinary search. It missed two edits in both directions. The targeted search supplied real inputs and observations for the three-part surplus and the stale revision. The regression accepts either replay with evidence. An unverified proof alone would fail that test.
