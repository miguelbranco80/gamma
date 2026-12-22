# Where did my second call go?

17 December 2026

An operator moves a crew while an order is waiting. Three implementations
can display the very same order after the call. One saved a move for
later, one ignored it, one ran a handler that chose to stay. Even an
accepted receipt can look convincing in all three cases.

[The decision view](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happens-if-i-call-while-it-waits)
now spells out the first two dispositions beside the handlers. The
checker compares the compiler's inventory with the executable switch
and requires a fresh committed history for every displayed cell. It
checks the receipt and revision, repeats the caller ID and inspects
the work and inbox. A change to the generated switch template can
cost coverage. Recognizing arbitrary host code would be a much
stronger claim.

Across the 23 [field recall programs](../04-bench/exp9-field-recalls/README.md),
all 138 direct combinations of state and input had a witness. Exactly
four edits changed that table. In `65c1` a notice disappears only while
a lookup is in progress. In `8db1` a move changes the saved order
immediately. A separate hand-written worker schedule tests both.
Removing a receipt, dropping earlier mail or accepting a duplicate
also failed the check.

This answers a question at the instant of delivery. Which saved yard
goes into an order after several more inputs still needs a separate
argument.

A [lost-input test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/early-input-review.test.mjs)
subsequently caught a diagnostic regression. Both checks failed as
intended but the broad inventory message hid the earlier, more
specific explanation. The CLI now gives priority to the early delivery
check. The test requires both disagreements in the saved report.
