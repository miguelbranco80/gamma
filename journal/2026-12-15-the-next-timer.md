# The next timer is a new obligation

I tried to add a timer observation to the verifier. Its existing progress
assumption turned out to depend on the state tag. In a state named Waiting,
a timer firing was weakly fair for as long as that action remained enabled.
An input could `enter Waiting` again. The old model still required the
firing even when every input replaced the timer.

I ran [two clients](../04-bench/timers.test.mjs) with a 30 ms timer and
advanced the clock 29 ms per input. With `enter`, SQLite had 100 cancelled
rows and one active timer after 100 inputs. The client was still waiting.
Stopping the inputs let it finish. With `stay` it finished on the second
pump. TLC at `a71e7f7` established progress for both. A third program had a
witness in which a timer fired in a different state after cancellation.
A fourth could sit on an already consumed timer without TLC seeing a
deadlock.

[The new projection](../compiler/src/codegen_tla/timers.rs) distinguishes
successive generations when one state can replace its own timer. Two live
values suffice because any replacement breaks continuous eligibility. A
third value records consumption. TLC now finds the reset cycle and the
deadlock, refuses the impossible witness and still accepts progress under
`stay`. Ignoring a firing consumes it too. Deferred timer events need
additional replay semantics, so export stops there.

This change says nothing about the difference between 1 and 30 ms.
It concerns the identity and lifetime of the scheduled work.
