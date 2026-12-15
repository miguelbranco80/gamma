# The same states, two fewer transitions

I ran [the control](../04-bench/outcome-graph.test.mjs) with the pinned
TLC and a second local build. I removed the possibility of `ArriveLate`
immediately after `Missing`. The two orders retained exactly the same
42 reachable states, including their last-action labels. The same post-arrival
state was still reachable after a read timeout. All six properties passed.
The original had 80 transitions. The edit had 78.

[Work on translation validation and testing model checkers](../02-studies/verification-coverage.md#checking-one-translation)
suggests an independent calculation. The outcome verifier now takes the
client's sampled decisions and computes possible recipient steps in
[JavaScript](../compiler/bin/model/outcome-graph.mjs). Starting from each
order it compares the successors in TLC's export for every reachable
state and checks the original order data. On a counterexample it follows
the reported steps and requires the reported violation. Weakening the lookup
predicate to `TRUE`, removing an initial order, adding an edge and inventing
a step all failed the comparison.

The five program checks covered 180 states and 306 transitions in total.
This is a bounded check on a particular translation. Both calculations
start with the same frame table. A formatter that drops equal inputs when
the samples are unequal will still pass both calculations. A stronger
argument about data needs a different source of evidence.
