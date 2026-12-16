# The parcel was chosen earlier

16 December 2026

The [parcel starter](../compiler/starter/main.gamma) printed every label in our sample after I added a rule refusing the parcel named `"rare"`. Gamma had observed that exact value during the run. By then it was trying different answers to `Desk.check`. The parcel had been chosen at the beginning.

[Revisiting an earlier input](../compiler/bin/model/compare-revisit.mjs) found the refusal in two more paired decisions after the first 2,360. Each suggestion changes one earlier scalar and runs the sequence again. Later inputs must still make sense. One test changed the wait from one millisecond to four. Only changing the SQLite deadline let the same alarm fire early and expose a spurious difference.

I then made one bank lookup refuse payments of 12,345. This time the first 32 suggestions were spent exploring approvals. Reserving room for different input kinds exposed the refusal on the seventh attempt. In [independent SQLite runs](../04-bench/automatic/revisit.test.mjs), the old program queued the lookup and the new one remained in `Paying`.

The distinction between finding an input and solving for it matters. Testing the amount directly provided a useful candidate. Testing twice the amount against 24,690 still escaped. So did a rule requiring two separately unusual values.
