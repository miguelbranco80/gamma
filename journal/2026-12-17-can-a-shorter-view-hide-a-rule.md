# Does the decision view show what the short review misses?

17 December 2026

Replayed [eight earlier experiments](../04-bench/auto-holdout/README.md#which-differences-survive-a-shorter-view) at `2fd36b2`. Their original one-file commands mixed ordinary and recovery reviews. The decision view is unavailable with recovery. I reused 116 plain reports and ran the other 75 again without recovery. The [scorer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/readings.mjs) checks the input bytes, exits, report hashes and the new transcripts before comparing two renderings of the same evidence.

Eight mistakes had already failed, two inputs were invalid and 181 programs had a decision view. All 96 mistakes with two views differed from their exact predecessors, including all 26 with identical briefs. Stripping line numbers and normalizing whitespace didn’t erase those differences. It also didn’t erase fourteen differences on controls with identical briefs.

One policy edit went the other way. A print shop can book the cheapest acceptable press or the earliest available one. Both the saved record and the outgoing request can agree on the same quote in either implementation. The two decision views were byte-identical. The short report showed the changed ranking because it retained the separate proof of the selection rule.

A useful view should put the selection rule beside the booking it affects. Today a reviewer may have to read eleven lines to notice it and still miss it in sixty. A changed view tells us what a reader could see. It doesn’t tell us what they would notice or whether the winner is right.
