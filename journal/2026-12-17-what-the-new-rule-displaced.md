# What the new rule displaced

17 December 2026

The first exact quantity rule was true and useful. Showing it
cost three lines on the depot. The two older reports that
[CI checked](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-key-groups.test.mjs)
had other things to say in that space.

In one, the lookup after a lost acknowledgement used the transfer
identifier. A later poll used the origin depot instead. The summary
still showed an odd example value. It had lost the two equalities
that explained exactly when the change happened.

In the [other](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/recurrence-timed.test.mjs)
the worker could keep polling every 30 seconds. The new explanation
of a successful offer displaced both the two SQLite iterations and
the conditions under which the cycle can repeat.

With a quantity available, the short view now takes that recovery
evidence and the limits on the actual write first. It shows the
quantity explanation only if the complete rule fits. The longer
views keep it. We retained the original assertions in both tests.

The number of successful solver checks is a poor guide to the value
of a short report. A new result can make the first reading worse.
