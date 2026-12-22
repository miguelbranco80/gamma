# Can I leave the recount without choosing its outcome?

17 December 2026

We were trying to give one call that always leads to the same place.
That was too strong for [the depot](../04-bench/depot/packet/baseline.gamma).
A fresh badge can get the depot out of a recount. The first tally and
the expected quantity decide whether it goes to manual review or queues
a filing request.

The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-strategy-branches.mjs)
first establishes that the first tally differs from the expected
quantity on entry to `Recount`. It then uses one rule for constructing
a call. Three distinct test badges suffice because at most two can be
present. Every possible exit must pass validation. Each also needs a
separate SQLite example. The report gives the difference threshold,
and marks these inputs as synthetic. Software can accept a badge and
still have no idea whether anyone counted the stock twice.

We found another distinction in the library. Every idle state has a
move. All nine state and caller combinations keep the book inside the
same group with no path to termination or new work. That can be
perfectly reasonable for a book. At the museum a notification can fail
after a successful commit. The action proof stops at that commit.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-call-would-actually-work)
covers 21 of 22 programs that may need a caller. The new open example
is instructive. Once a recall with the largest number is recorded,
where would a larger number come from?
