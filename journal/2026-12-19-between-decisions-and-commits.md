# When does the outside world see WaitingApproval?

19 December 2026

Consider a requirement over observable events in [Payout](../04-bench/exp2-payout/payout.gamma). Once a budget check is outstanding, must we eventually reach a point where neither check is outstanding and no approval has been handled yet?

The answer depends on what counts as a point. From the last passing check the program enters `WaitingApproval`. It may immediately handle an earlier approval and enter `Paying`. A client reading between transactions can miss the entire wait.

The [schedule](../compiler/bin/core/schedule.mjs) and [TLA+ specification](../compiler/bin/core/Core.tla.in) now support a bounded queue of caller events. A depth of two keeps both approvals, including a bad one followed by a good one. My first test expected the observation at every intermediate `WaitingApproval`. It failed. The first invalid message can *stay* in that state. The tag remains the same but an approval has now been handled. [The revised test](../04-bench/automatic/core-defer.test.mjs) requires both distinct histories.

For the public rule, both graph checks found the response at decision boundaries. Both rejected its committed interpretation. In a separate audio editing test reversing the queue changed an action. Halving capacity removed reachable states. Neither change may pass graph comparison.

The graph keeps order and multiplicity. It still forgets the values submitted early. Checking which payload actually ran, which revisions committed and what survived rollback needs an execution.
