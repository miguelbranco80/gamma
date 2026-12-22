# The minimum score was four

16 December 2026

The [conference program](../04-bench/auto-holdout/fresh/conference/app.gamma) rejects scores below three when choosing presentations. An oral presentation requires nine points in total, so neither reviewer can have given three. Each score must be at least four. Finding that fact takes information from the earlier handler as well as the one making the decision.

We added [necessary conditions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-conditions-must-hold-at-this-point) to the same induction. Grouping matters. An early version printed a lost reviewer check only at the first affected outcome. Now it names all three. We also check the other direction. Requiring two experts instead of one retained all the previous positive requirements and introduced a new one.

On the 25 existing warehouse and conference cases the saved facts and prerequisites alone changed for eleven of sixteen faulty edits, one of two intended changes and no controls. These were known examples. Swapping shipment fields or changing a view can leave all the guards intact. The existing two-version comparison still matters.

On the 22 stripped programs we found 22 conditions and checked them against 1,938 observations at the relevant steps. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prerequisites.test.mjs) include an intentionally impossible requirement and an alternative route to the same write. Badge values, reviewer strings and dates are ordinary data. The proof says what the program required of those values, without establishing who submitted them.
