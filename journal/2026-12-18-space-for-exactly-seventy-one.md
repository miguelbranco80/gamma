# Space for exactly seventy-one

18 December 2026

One, two, three, room for four. Every example for the five recognized cold store equations followed that pattern. The rule might always use the latest order or it might take the smaller number. We never saw the difference.

[Replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-runs.mjs) now tries to change just the reply. For a single numeric field it tries the last correction and its two neighbors, keeping the original launch and caller inputs fixed. This catches the program that subtracts a crate when the order just fits. Still, increasing corrections hide the program that remembers the highest order.

The next step is to ask for a history where the pending write breaks one of the unresolved comparisons. If several histories work, [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-search.mjs) prefers a decrease and a third number. The solver can suggest, but the validated runner and the store determine what happened.

The [independent scoring code](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/comparisons.test.mjs) sees all ten distinct violations. Moving the subtraction to a single equality at 71 still yields 70 queued. Rejecting that reply in an executable rule removes the example. These experiments use the original nine programs after scoring and two new controls.
