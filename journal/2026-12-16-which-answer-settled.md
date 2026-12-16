# Which answer survived cancellation?

16 December 2026

Two reads start together. The first completes, cancelling the other and starting a third. All three can reach the adapter. The last two can get identical answers. Which one closed the outstanding request? Our [reproduction](../04-bench/automatic/recovery-settlements.test.mjs) changes only the attempt in the delivered event. Every comparison of the issued and delivered request bodies still agrees.

Recovery now [observes the step](../compiler/bin/model/recovery-dispatch.mjs) as it runs and reads the newly settled row when SQLite commits. This catches an independent edit that changes a settlement into cancellation even when the program chooses the same next state. For a read retried after a worker dies, the same attempt number can identify two handoffs. The generation matters too.

The [history check](../compiler/bin/model/recovery-settlements.mjs) repeats the attribution after the report has crossed a process boundary. It uses only the appropriate branch from the interruption point. A sibling's answer is never evidence about the third attempt. This gives us the information to compare a reply with the fields of the request it actually answered, including after restart. A service can still send an untruthful answer.
