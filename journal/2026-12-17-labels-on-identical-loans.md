# What can equal arguments hide after a retry?

17 December 2026

The existing example shows the same code twice. It cannot tell us whether the handler chose a different original loan if those loans have equal codes. I wanted independent evidence before asking a source analysis to make that distinction through retries.

The [new check](../04-bench/parallel-replies/README.md#what-happens-when-both-loans-have-the-same-code) gives each allocation a passive label in a second version of the program. It reads the actual outbox, observes the label at a close and compares each step against rules written separately from the compiler. Both versions also run with different codes.

For returns, the second loan always contributes an ordinary reply before the machine can finish. The first sometimes contributes none. Swapping the stored loans on every failed attempt makes the reverse possible too. In crates, three successful replies for amber can take the machine to `Aboard`.

I ran 414 fresh SQLite instances across these three programs and their labelled versions. Changing the retry target passed on equal inputs in the plain build. It failed on labelled inputs. Delivering to the wrong attempt changed the persisted statuses even when the arguments were identical.

This checks concrete paths through hand-written rules. The next test is whether a reader can get the result from the original source alone, with no labels and no bound on retries.
