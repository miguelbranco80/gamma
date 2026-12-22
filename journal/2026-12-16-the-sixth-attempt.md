# What happens on the sixth attempt?

16 December 2026

An abstract loop could be an artifact of dropping a counter or ignoring a check. I wanted to see the same request come back. [The experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-loops-actually-repeated) uses the graph to suggest the order of replies. A separate search supplies actual arguments. A fresh build has to reach the loop and run it twice through SQLite.

All six did. In payments, after a post timeout we asked the bank about the same order four times and received four negative replies. In the Writer, we first needed a real caller and an assigned payment. Confirming a different item left the payment outstanding. Both stories also ran with the original executable rules.

The strongest objection came from a [tiny polling program](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/recurrence.test.mjs). We checked the same live data at attempts 1, 3 and 5. On attempt 6 the program could see the new ID and take a different branch. The history and counters really did change between snapshots. Erasing those differences in a proof would have been wrong.

I also tried ignoring the poll timeout. That stranded the job when the timeout consumed its only outstanding read. The separate deadlock replay still fails the review. A useful answer needs to name the reply that made the difference.
