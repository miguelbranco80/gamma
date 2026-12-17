# Ten worker deaths without a single stock posting

17 December 2026

The [warehouse](../04-bench/auto-holdout/fresh/warehouse/app.gamma) wants a second counter. It ignores the same badge. Both counters must name the opening bin and agree on units within five minutes. We tried ten real process deaths on the resend variant without ever interrupting the write. The comparison of request bodies quite properly refused to report success.

We ran the [frozen checks](../04-bench/auto-holdout/fresh/run.mjs) again. All 1,518 observations across warehouse and conference still match. At `832867c` only the variant that accepted the same badge twice reached an interrupted post. A [targeted search](../compiler/bin/model/caller-crashes.mjs) now reaches all 13 warehouse variants. It uses real caller deliveries and no invented timer, request or claim. Two more interruptions on each of 12 variants brought the total from 133 to 157 process deaths.

Only `resend` wrote again after losing the reply to a committed post. An ordinary simulated recipient created two records. Remembering identical method and body pairs left one. The original went to review.

The [controls](../04-bench/automatic/caller-crashes.test.mjs) change an earlier badge without changing the final payload, alter a claim, deny a count, require a large count, arm an overdue timer and issue a sibling request. We still miss ordinary answers on several paths. The next question is what happens when the worker dies while committing the second count itself.
