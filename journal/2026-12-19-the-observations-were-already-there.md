# The observations were already there

19 December 2026

I put two bad rules into a copy of the payments pair. A caller should never enter Recording. Its worker should never issue a second watch. The paired replay finished with two receipts and neither bad rule was reported as violated.

Both rules were still marked possible. The induction had left them open correctly. The [evidence reader](../compiler/bin/core/evidence.mjs) looked for the first violation on standalone histories. On a paired run it only inspected local transfers, rules, departures and the batch.

The ordinary paired run now records each party at its own decision boundaries. The same publication reader found both callers in Recording at decision three and the second watch at the worker's decision three. Both callers had a receipt at decision four. The rule limiting a caller to one bank post held. Adding together the two callers' commands would give the wrong answer.

A failed transaction made a useful control. The [Git run](../04-bench/automatic/core-callers.test.mjs) reaches a lookup and then refuses a candidate receipt. The lookup counts. Only the following successful run witnesses a published answer.

Git also broke a conjecture that every apply command had the same operation. There were two assigned tickets at the first issue and one left at the next. This is a perfectly reasonable change across requests. The report now shows those counts alongside the comparison. A release requirement about retries of one request needs a narrower scope.
