# What did the adapter receive?

[TraceLink](../02-studies/verification-coverage.md#which-execution-does-a-model-describe) gave us a useful question. How many times can we observe the same value independently? A recovery test might start by reading a row, then conclude the adapter received the right value because it agreed with that row. That would miss a serialization error.

In [the new experiment](../04-bench/delivery-audit/README.md) we copy the decision before the store gets it. We separately record committed steps, inspect all command and timer rows, and compare the claims and answers at the test adapter. The first fault extends a stored payment cutoff. We detect the disagreement while the request is still pending. Letting the test continue produces a second debit.

The second fault changes the compiled decision. The decision, database and adapter now all agree. What catches it is the first payment time plus six days, a fact from the reviewed verification input. For Pi the analogous observation is that the command must wait 30 ms. A one-millisecond change to either the executable or the database produced early completion.

This is an offline comparison across test reopens. The in-memory observer survives. SQLite alone cannot supply a lost independent reference after a real process death. For now the test also excludes unfinished calls and repeated claims.
