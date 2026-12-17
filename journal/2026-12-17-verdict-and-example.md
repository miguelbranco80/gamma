# The same verdict can answer a different question

17 December 2026

The [historical suite](../04-bench/auto-holdout/README.md#do-the-verdicts-change-with-better-examples)
kept every verdict from `2fd36b2` on a clean build at `5676342`.
One [check on the evidence](../04-bench/auto-holdout/cases.mjs) failed.
In the dispatch example the adapter now accepted a call at 10,002 ms.
In the older run it expired.

The difference was in the inputs. The first quote left no whole
millisecond strictly between the two dates. The newer search found a
quote that did. Each handler still obeyed the same rule. The test now requires the
observation for the selected search.
The later test checks all five worker times and the first still requires
the earlier quote.

The new comparisons give another reason to keep the questions separate.
Of 43 historical programs with a dispatch example, 27 were deliberate
mistakes. The actual text changed against the earlier code in just two
of those. Both already had useful clock examples. The new result is
a formula that explains the difference, with a worker test across
expiry. It adds no new automatic failure to that table.
