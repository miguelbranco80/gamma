# One execution can answer several questions

19 December 2026

I added a limit of two watches to Writer and asked to see a third. The ordinary batch finished after two. Its retry example also stopped at two. Both questions stayed open.

The model checker had already found a loop. The harness had already executed several turns on SQLite, read the command history, closed the database and compared the reopened state. The report still called two the largest observed count. That was a defect in how results flowed through the tool. A larger search budget would have hidden it.

The [regression](../04-bench/automatic/core-callers.test.mjs) now reads the first appearance of the third watch in the saved replay. That single execution refutes the limit, establishes the witness and updates the largest observed count. The [shared queue test](../04-bench/automatic/core-linked.test.mjs) uses the same observations when a caller arrives late or another caller has already received an answer. No finite prefix establishes infinite repetition.

There is a related trap in [deferred approvals](../04-bench/automatic/core-defer.test.mjs). The state just before the first approval is observable at a commit in a reference run. It exists only inside a transaction when two early approvals replay together. Both are decisions. Only the former is an independent publication. The injected abort restores the original store and contributes no positive observation.
