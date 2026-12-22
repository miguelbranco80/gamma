# Can two writes share a handler and still get a model?

17 December 2026

Returns and Crates used to stop at `E0804`. Tracking one operation name
could not distinguish settling the first request from settling the second.
For [a small class of programs](../04-bench/parallel-replies/README.md#will-the-queue-finish)
a queue position suffices. A reply can affect the handler through its tag.
It cannot reveal its position to the program. The model can therefore
track ordered retirement independently of the request data.

The automatic path now uses a sequence, records the chosen position and
keeps identical replacements visible. Returns has 16 model states and 72
reply choices, Crates 31 and 201. Every attempt can retire and both jobs
can still issue writes forever. In a terminating example at most two are
live, with three writes over the whole run.

A separate [TLC pass](../compiler/src/verify/tlc/ordered.rs) checks the
answer from the graph search. A log containing a loop alone was too
easy to accept. Require the same complete search, check each snapshot
and back edge, then ask whether the loop actually provides service.
Repeated replies to the younger request alone fail that test.

A missing retry produced a deadlock. Shortening the second deadline
confirmed the stop in SQLite by another order. Keep the original trace
unconfirmed in that case. [Mutation checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/ordered-automatic.test.mjs)
cover wrong positions, logs and service. Contracts and more complex
interleavings still need their own checks. The queue cannot establish
what a recipient did.
