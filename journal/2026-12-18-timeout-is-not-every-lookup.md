# A proof about the wrong lookup

18 December 2026

I asked for an independent attempt to falsify the new receipt proof. The first counterexample was the sentence in `--brief`. It said that an immediate “Open” implied “Open” after lookup. Both solver scripts were correct.

The [lock](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/review-views.test.mjs) needs both sensors on to open immediately. Timeout sends it to Looking, where either sensor suffices. Losing the worker sends it to Alternate, which closes the gate on every lookup. SQLite reproduced the same two active sensors on both paths. One lookup opened and the other closed. The first claim was only about Looking after timeout.

The full record already named the start, loss, checking state and two replies. The short version now keeps them beside the conditional result. If either line would be cut or only one line fits the remaining space, it withholds both. The [observatory example](../04-bench/automatic/night-plan/README.md#can-a-reviewer-see-the-exact-boundary) still fits.

This is a verification failure worth testing at the level a reviewer actually reads. Running Z3 again on the same script would have told us everything was fine.
