# Two five-second calls

16 December 2026

Both cancellation commands are in the same claim. Both have five seconds to run. It was tempting to give them a single deadline. The [managed-client test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/earlier-retries.test.mjs) gives the first adapter two milliseconds of synchronous work. The second starts its timeout a little later.

At 5,000 ms the budget cancellation times out. At 5,001 ms compliance reports that it has drained. The budget retry was already pending before this reply. It survives processing the reply, then reaches the adapter. An extra pump can reverse the roles. Both schedules work with the actual SQLite state and a controlled clock. The [review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/earlier-retries.mjs) checks the stored request and its generation when reconstructing a handoff.

The other two open questions were different. Could a budget retry survive a reply to its own route? The [inductive count](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/after-input.mjs) bounds all live attempts on that route before one is retired. That rules out a second one here. Across the corpus this gives 47 exclusions and two examples. An earlier call already running elsewhere can still complete later.
