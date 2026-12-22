# The last move before a match

17 December 2026

The [recall shop](../04-bench/exp9-field-recalls/main.gamma)
uses a different yard depending on which event arrived first.
Knowing that just one order survives leaves the important question
unanswered. Does the crew go to the right yard?

We tried one more [induction](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-prefix-proof.mjs).
At any point before the first qualifying notice, describe the
saved record using the reply and the last move so far. A move
replaces the yard. A skipped notice leaves it unchanged. At a
qualifying notice we can now compare the actual decision against
that description, including the order in the request, the one
saved locally and the timeout. No input after that entry can
change either order in this transaction.

Across 23 recall versions the calculation held for all 46 replies
returning to Ready. The formulas differ. In one variant the saved
order uses the last move and the sent one uses the launch yard.
For 38 replies we also ran a four-input history with distinct moves
on both sides of the qualifying notice. Changing the database
to send the first yard failed review.

A [second application](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-prefix.test.mjs)
records the first level below a threshold. It retains a later route
change but ignores a later reading. A 131-input SQLite transaction
matched that prediction. A different edit made a skipped notice
change the yard. The value proof then stayed open while the queue
position proof still held.
