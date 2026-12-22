# Which receipt goes back?

18 December 2026

The [Writer](../04-bench/exp4-payments/writer.gamma) can hand back a receipt for payment A just as it switches to watching B. The earlier check could tell us whether a malformed receipt prevented the switch. It could also verify all 169 active saved and outgoing fields. It never looked at the value returned to A.

I changed only the solver's copy. Returning the posting reference in place of the ledger entry passed the structural coverage check. Both fields are strings. The branch and the next watch were still correct.

The event projection already carries both sides of `reply`. We now [compare each argument](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-receives-which-receipt) with the original expressions. This also checks the guard and which sends came first. Giving two replies on one line separate positions matters. An untaken arm has no obligation to produce a receipt.

All 42 active reply fields on the two workers agree. Across these and three additional variants, changing each of 132 active values separately stopped the comparison. The 30 inactive fields are reported separately. The earlier full audit caught changes to all 1,586 exits, 16,434 active assignments and 3,865 public reads. Those numbers describe local translations, including paths a live provider might never allow.

An accurate copy of a mistaken expression is still possible. A caller, a queued item and a real attestation have to tell us whether the answer is right.
