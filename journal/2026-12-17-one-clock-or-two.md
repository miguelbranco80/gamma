# Does a stray score restart the race clock?

17 December 2026

The [desk](../04-bench/sprint/packet/baseline.gamma) stores its cutoff, then waits for the alarm or the second run. A report with the wrong bib can leave every visible field unchanged and still replace the alarm. Even an exact comparison of the two dates misses reentry at the same millisecond.

The [new review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-a-stray-input-restart-the-clock) checks every transition back to the initial waiting state, including returns from other states. We have to exclude spending the timer too. A timer handler can stay and leave no active timer. The [Lean argument](../04-bench/automatic/FixedAlarm.lean) joins those obligations over an arbitrary sequence of steps and reopens, conditional on the transition model. It uses no axioms. Five changed premises or worker rules break the proof.

Of the twenty independent source edits, one resets the clock. SQLite found the original deadline of 90,037 ms still stored while the new timer was due one millisecond later. Nineteen edits preserve the timer, including several scoring mistakes. Other controls change only the saved clock, both clocks or only the timer ID. Changed database writes at creation, on a stay and on close invalidate the check.

The late worker still posted once when pumped 8,176 ms after the deadline. That scheduling example and the preservation proof answer different questions. The proof gives no time bound for the service.
