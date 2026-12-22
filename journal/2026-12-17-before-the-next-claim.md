# Which caller survived the restart?

17 December 2026

In recall variant `8db1` a crew moves while the worker has an
unanswered dispatch. A replacement worker opens the database and
starts a lookup. The move should reach the stored order immediately.
The notice beside it should keep waiting. It was the last reply in
the suite without an automatic account.

Two different observations matter. When the transaction commits,
the lookup is pending. When the recovery worker hands it to the
adapter, it is dispatched. Looking only at the end can miss an
incorrect payload that was repaired before the handoff. The
[restart test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-restart.test.mjs)
perturbs each observation separately. The new replay reopens a
real database, inspects the commit and the handoff, and checks the
worker history.

The [queue argument](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-commit-passive.test.mjs)
also has to distinguish a handler that stays in place from an input
which is deferred again. Tracking one arbitrary queue position
handles both. A notice survives at any position. No move does.
Longer independent histories check what the lookup and the returned
yard actually contain.

Across 23 variants all 138 reply decisions now check. The
[audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-work-survived-a-restart)
reran those solver files and 48 commit proofs. This is one restart
with one abandoned write. No observation here establishes what
happened at the crew service before the worker died.
