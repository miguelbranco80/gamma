# Can one worker drive four models?

The first [host model](../04-bench/exp7-pi/driver/Host.tla) ended as soon as a worker recovered. It could not tell whether the application handled recovery correctly. I tried [one worker](../04-bench/exp7-pi/driver/model/README.md) around each compiler-generated event relation. This keeps the application decisions while removing the compiler's default answer and alarm fairness. The new assumptions cover the host, time, eventual end of faults, and managed response or timeout.

The most informative run removed the scan after a claim. Deadline still passed its own eventual completion requirement. Its request could time out. The invariant requiring a parked worker to be watching outstanding timers failed immediately. A second Payout control kept the error retry but dropped the immediate rejection signal. It also passed eventual completion. Eventual progress is too weak to diagnose a late response or a missed opportunity to act.

I initially got a violation even on a Payout trace ending in Paid. Its set of timed states was empty, so the timer property had become constant. A [two-state control](../04-bench/exp7-pi/driver/model/Tiny.tla) reproduced the difference between pinned and locally installed TLC. Expressing timer presence as state membership preserved the condition. Both versions then agreed on the four positive models and nine controls.

The worker is handwritten. I would treat its agreement with executable code as a separate question.
