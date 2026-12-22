# When does the old reading disappear?

18 December 2026

A different loss happens inside Gamma. Consider a [desk](../04-bench/automatic/headsets/README.md#when-can-the-desk-no-longer-recover-the-previous-number) with two headsets. It asks for both and hears that one went out. In a second history the only change is that both went out. The displayed balances are one and zero.

Return one headset. The program makes the same request in both cases. Compare the rows before the locker even answers. They are identical. A reply giving the accepted quantity alone cannot recover which balance came before, unless we obtain another source of information.

[One-file review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/balance-contrast.mjs) can now generate those two histories and replay them in separate SQLite stores. It checks all seven tables after the first reply, during the second wait and after the second reply. Corrupting both histories in the same way and recomputing their checksum still fails the cross-check against the commands and states.

The [experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/balance-contrast.test.mjs) found four cases in ten versions. Two lost the distinction before the next answer and two when handling it. A calibrated instrument that deliberately replaces its previous estimate produced the same pattern. Report the loss and when it happened. Deciding whether the earlier reading must survive needs the intended meaning of the new one.
