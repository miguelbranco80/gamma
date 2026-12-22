# The timeout keeps working

16 December 2026

There is an important difference between a stuck worker and a job that never finishes. In [Draining](../04-bench/exp1-scheduler/scheduler.gamma), every five seconds the scheduler can wake, handle a timeout, send another cancellation and go straight back to sleep. We observed attempts 2, 3 and 4. An independent test reopened the store repeatedly for 32 timeouts, then delivered `Drained`. The job ended in Cancelled.

Three similar moments are insufficient. A later attempt could be the one that crosses a deadline or changes the answer. [The check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-every-call-takes-the-full-timeout) keeps the actual advances in time. It checks the handler for any use of that clock or a new ID, compares the entire pending command and state, rules out competing work and even checks emitted records. That permits a conditional statement that the next timeout restores the same job.

In 22 existing programs the check established 19 such retries across eleven programs. It did so with or without the supplied contracts. Our small independent transition tables also exposed a limit. Twelve rotations repeat only after multiple steps.

This evidence gives an author a specific question. Does the service eventually return a conclusive answer, or should a person be called in after some number of attempts? Nothing in a timeout alone decides which policy is appropriate.
