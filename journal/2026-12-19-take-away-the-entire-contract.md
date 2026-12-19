# Take away the entire Payout contract

19 December 2026

First I left out the policy. The settlement progress check happened to expose the hidden retry counter. Once the projection kept enough distinctions to establish progress, the [command analysis](../compiler/bin/core/counts.mjs) could derive five for both payments and lookups.

That was a weak experiment. Removing the entire contract exposed a dependency on which question the model checker happened to ask. In the first run the solver spent all three refinement rounds on termination. A payment loop was still present.

The [refinement search](../compiler/bin/core/separate.mjs) now takes charged loops from the table as candidates alongside response counterexamples. Questions that have had fewer successful splits get priority. Every proposed distinction still has to pass the same implication and table checks. With the contract removed the search recovered the upper bound. The first path attaining five in the model still failed to replay.

Several paths can tie. I used the existing history observer to ask for any path with that total. SQLite reached five. Changing one increment to a constant then produced seven payment requests on one reopened instance in my run. Seven is a sample. The model still has a loop. The [regression](../04-bench/automatic/core-programs.test.mjs) checks for more than five.

A change in the implementation can legitimately change its inferred maximum. [The optional release check](../compiler/README.md#counting-commands-on-a-decision-table) requires agreement with an independently supplied number. It would reject both removing retries and allowing another request. It says nothing about the number of remote debits.

A [headset desk test](../04-bench/automatic/core-defer.test.mjs) caught a related mistake. A charged path and a failed attempt to replay a return at full stock exposed the same missing distinction. Taking the first split immediately lost the original queue observation. Gamma now records those observations before choosing among response, queue and count paths. Any actual disagreement with the runner stops refinement.
