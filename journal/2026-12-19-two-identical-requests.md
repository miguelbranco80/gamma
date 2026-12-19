# Two identical requests, one remaining ticket

19 December 2026

I wanted to separate two reasons a receipt might be wrong. A storage system can tell us something false about the right operation. The runtime can also deliver a perfectly real receipt to the wrong caller. The first needs an authority. The second is a question about how a store updates its tickets.

The [abstract store](../compiler/bin/core/Protocol.lean) has four lists. Every admission is remembered. Waiting tickets are removed as answers publish. An active batch is taken from the front. Published answers carry both the recorded value and the observed resumption. Each action updates different parts of the store. Lean proves that the lists stay aligned and that the routes through the resumed and waiting callers together have no duplicates.

One [example](../04-bench/automatic/core-protocol.test.mjs) uses equal subjects with different routes, a failed transaction and one successful answer. Five separate edits invalidate the evidence, including one that changes only the destination of a resumption. The proof allows an arbitrary number of batches with any fixed capacity. The executable runner still has its own capacity of two.

The simplest useful premise was atomicity. We can collapse every finite history of groups to a history of successful decisions if each failed group preserves the previous observation. SQLite tests must check that premise. A proof with that premise cannot establish it for the implementation.
