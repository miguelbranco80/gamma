# One tool call across two processes

The payment guard had a process test. Pi poses a slightly different question. Its final tool says `Saved` and its receipt query says `Found`. Neither reply carries a receipt number. Can the same [guard](../runtime/src/outcome.ts) make a decision from a separate record?

[The test](../04-bench/outcomes.test.mjs) supplies an approval, a ticket and a draft with three different identifiers. The reviewer returns a pair outside both verification examples. A scripted [worker](../04-bench/exp7-pi/guarded.mjs) waits for approval and advances the clock through the 30 ms timer. We kill the process inside the final tool. The parent reads the recipient database before restarting the worker.

A kill after saving produced one call, one row and a successful receipt lookup. A kill before saving left no row and required review. Replacing the lookup with a second call left the job in `Recording`. The guard saw the row and refused to contact the tool again. Sending unapproved text made zero final calls. Inserting a duplicate between processes made the guard refuse `Found`.

This is a test of the Gamma parent with a local tool. The process that rejects a reply cannot undo an extra row, and checking for an existing record cannot serialize independent writers.
