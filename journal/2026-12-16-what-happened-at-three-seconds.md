# What happened at three seconds?

16 December 2026

An earlier report told the reader that check-in changed an answer. It omitted when the caller checked in. “CheckIn” alone explains very little. Three seconds is exactly when the alarm can fire. Putting the instant and the two answers next to the changed comparison makes this a small review.

[The text controls](../04-bench/auto-holdout/readable.test.mjs) also cover a lost receipt, a changed room booking and an interrupted print job. The recovery summary distinguishes two cases. A program can ask to print twice. A transport can deliver one request twice even if the program never retries. In either case the answers depend on how the recipient records a duplicate. The report now keeps the actual simulated request, outcome and missing samples visible.

A different source of confusion came from comparing two identical programs. Both reject every payment at creation. The model samples omit enforcement, so both programs have matching model paths. The proof also compares their guards, correctly concluding that both reject the same thing. [A recovery run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/review.test.mjs) shows the actual rejection. We now say which execution omitted guards, and which file got the recovery test.
