# The loop has two speeds

16 December 2026

Our first automatic check found all 26 waits that repeated immediately in the small independent study. Twelve other programs kept going, but the check left them open. In one example, a five millisecond timeout changes the saved value from four to five and sends a different request. Eight milliseconds later the next timeout brings it back to four. The waiting time, value, request and emitted record can all differ at the intermediate step.

The [extended check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timeout-loops.test.mjs) follows up to four timeouts. We have to see the whole sequence twice in SQLite and check each handler, including the last step that returns to the first. A deadline consulted only by the second handler can still defeat the argument. In [64 tiny programs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timeout-loop-matrix.mjs) it now proves all 38 cycles and none of the 26 terminating ones.

A Writer needs another piece of evidence. We obtain an actual assignment by starting a caller and flushing its queue, then check that the waiting caller's record stays unchanged throughout. One test independently observed 20 timeouts while the payment remained in Recording. Swapping the saved posting invalidated the replay.

Three assigned waits bring the total to 22 proved cycles across 13 programs. None of this predicts how many timeouts a real service will send.
