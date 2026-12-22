# Which permit did the program use?

16 December 2026

The [first program](../04-bench/automatic/permits.gamma) checks two subjects. It pays the first with the first grant. An edit switches to the second grant. Both pass an owner rule requiring the original subject. The desk saw the same sequence of method names. The [SQLite replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/permits.test.mjs) found the payment using `B/2` where it used to use `A/1`.

Both grants came from `Desk.check::Approved`. Stopping the analysis at that name hid the change. But the program already distinguishes these values in order to use one. Carry the handling state with each reply and count later handled answers of that kind through the saved fields. Then look at every request that could have supplied the selected answer. This works across a helper and through a loop.

There are two useful limits. In a version processing both answers in one state, we still distinguish the first grant from the latest. We lose the subject when multiple requests into that state disagree. And if the program always checks and pays B, their agreement says nothing about whether it owed A.

This took a more precise analysis. The programmer made no changes to support it.
