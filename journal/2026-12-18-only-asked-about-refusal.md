# What the refusal search left open

18 December 2026

I called the last guarded Payout exit open in the [previous entry](2026-12-18-count-the-result-labels.md). That was true of one search and wrong as a summary of our evidence. It looked for an unavoidable conflict on `Checking + Cancel`. A possible joint issue left it with nothing to report.

[The separate check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-multiple-admission.mjs) had already proved that the active cancellation requests pass their guards on fresh paths. There is a history for cancelling the budget check, one for cancelling the compliance check and one for cancelling both. The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs) now matches the same state, event, source line and ordered request sites in that proof, checks the solver file and its answers and requires the joint execution.

The distinction matters for changes. Add an exception for one rare owner. The previous examples still pass. A separate actual refusal now prevents the positive conclusion. When the proof cannot handle a regrouped calculation, four passing examples still leave the answer open.

In the local 60-program run the only guarded single-exit caller counted as admitted. The wider run contains many other sorts of guards. This count only concerns caller handlers with a single source exit containing guarded requests.
