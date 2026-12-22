# Which guarantee disappears on retry?

17 December 2026

With two equal loans, swapping the saved positions on timeout changes
neither the returned message nor the number of linear handles closed.
It does change who can close on whose answer. In the original program,
whenever the batch finishes, the loan that started in the second slot
closes on a reply for a request made with its code. The swap preserves
that guarantee until a failure is possible.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/handle-answers.mjs) now compares ordinary
completions against the full queue graph. A shorter first-answer check
misses this distinction. The comparison needs a real terminal history
on each side before claiming a loss. It retains a shortest model sequence
showing one, with the queue position at each step. The [short report](../compiler/bin/model/brief.mjs)
puts the result ahead of a repeated example of the same immediate close.

In [128 variants](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/handle-matrix.mjs), a
separate calculation used just the two initial requests and the ordinary
handler to predict the clean result. Forty-eight variants lose at least
one match when failures are allowed. [A labelled SQLite run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs)
accepted the selected sequence for the swap. That test injects the timeout
tag. A legal schedule of timer expiries and recovery steps is a further
question.
