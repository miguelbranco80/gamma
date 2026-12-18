# What was pending when the depot replied?

18 December 2026

The [school trip](../04-bench/automatic/shuttle/README.md) shrinks to a useful case. A group of one becomes two. The bus has room for two. The depot confirms one. Both releases really had a booking for two pending, yet the candidate says Ready and the previous version advises calling the depot.

That last check matters. Until we look at the request, the earlier correction gives us no reason to believe the machine acted on it. The comparison now retains a common request only if both sides agree on the pending attempt and all its contents. The ordinary builds must repeat that evidence. In a [second test](../04-bench/automatic/paired-path.test.mjs) a reply addresses the second of two requests to the same service.

The five bad edits took 26 lines of short reports before and 35 afterwards. A reader can now recover all five sets of inputs. Previously no short example supplied the full history. The comparisons kept their verdicts and the equivalent rewrite remained preserved. This measures available information, leaving human reading speed open.

Even identical pending orders tell us nothing about delivery. The [depot experiment](../04-bench/automatic/shuttle/follow.mjs) explicitly separates the steps from the comparison and what we made a simulated service do next.
