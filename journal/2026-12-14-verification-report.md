# When a counterexample has no name

14 December 2026

I ran the same scheduler and payout mutations under the local TLC build and TLC 2.19 from the 1.7.4 release. Four progress tests failed on the release. The mutated programs still broke their promises. That release just printed “Temporal properties were violated.” A test that accepted any failure would also pass on a broken model or a missing Java installation.

The [test runner](../04-bench/tlc.ts) now keeps the full result and runs each temporal property separately when the name is missing. The [compiler command](../compiler/README.md#checking-a-contract) reports the first reproduced failure with its own trace. Both builds passed all fifteen scheduler and payout model and trace tests. The new command also has [negative tests](../04-bench/verify-cli.test.mjs) for a deleted claim, a missing jar and an unsupported model.

The exporter could silently select the first possible initial state or collapse two sends to the same operation into one request. It now refuses those projections. We still need separate evidence about command arguments and ordering across steps. The bounded report spells out those limits and lists the weak fairness conditions separately from the author's assumptions.
