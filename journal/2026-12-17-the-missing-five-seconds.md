# Could the readers tell which count got sent?

17 December 2026

The census [reading trial](../04-bench/field-trial/README.md#could-a-reader-spot-the-wrong-count) separated evidence from the answer key. An independent AI author chose the rules and edits. Six fresh AI readers saw only the brief and twenty anonymous reports each, two readers per format. They returned judgments and reasons before we opened the key. All twenty single-file reviews completed as `analyzed`.

Each short-report reader found six of fourteen departures. Seven faults and five matching rewrites produced exactly the same eleven lines. Asking the reader to think harder cannot recover missing information. With the decision view each reader found fourteen and accepted the six matching rewrites. Each full-report reader found fourteen and left all six rewrites open. None flagged a matching rewrite.

The readers gave us a useful test. In `73ec62953f33`, the long report describes looking up the census after a lost submission but prints a duration only for submission. Both readers wanted the duration for lookup. In the decision view they could see five seconds after either a timeout or an interrupted write. The verifier already had those values.

Keep the [reports and individual judgments](../04-bench/field-trial/ad6f382.json) with the [scorer](../04-bench/field-trial/review.py). The brief is still doing work. Only it says that the lower count should win. We have evidence about what six agents could read on one new problem. We still need humans and a clock.
