# An error before the round ends

19 December 2026

I sent two requests for the same operation. A reply must echo the number on its own request. One number was zero, so the handler could divide by zero on a perfectly valid reply. Direct dispatch reproduced it. The verifier reported only a possibility, even after its proposed reply caused exactly the predicted failure.

The [runner](../runtime/src/runner.ts) waits for all the calls in a group to finish before it reports an error. The test adapter was deliberately holding the other call open. By the time the pump reported a problem the replay had already decided that the expected failure was missing. Stopping the other adapter could even make its cancellation arrive first in the pump's list of errors.

The [replay](../compiler/bin/core/replay.mjs) now observes a thrown dispatch at the store, after the abort. It rethrows the original error. To count the failed reply it checks the attempt, generation, payload and kind as well as the error and unchanged checkpoint. A refusal on the wrong request can no longer stand in for the division.

In [both orders](../04-bench/automatic/core-replay.test.mjs) the reopened store still shows two dispatched requests. Each adapter ran. Only launch committed.
