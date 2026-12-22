# An old request and a new yard

17 December 2026

The last two open screens in [the recall trial](../04-bench/exp9-field-recalls/README.md#what-if-the-yard-changes-during-lookup) had the same problem. A timeout or a worker crash queued a lookup. A move waiting in the inbox changed what the user saw before the transaction committed. A notice stayed in the inbox. We knew which inputs ran and which request survived, but we had no equation for the final yard.

A pending request already owns a copy of its arguments. The proof can freeze those arguments before following the saved fields through an arbitrary sequence of replacements. The real lookup takes the serial and notice. In a separate control we included the yard in the lookup too. We changed the proposed equation for that argument both in the reply and in the queue proof. Z3 still found a disagreement with the actual send. Altering only the pending SQLite payload failed the replay check.

A [second application](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-commit-passive.test.mjs) revealed a missing condition. Tuning a radio while ignoring labels keeps a poll pending and a three-second alarm active. A proof for every incoming clock failed. At the last representable deadline SQLite committed the channel change. One millisecond later it rolled back and kept the input waiting. We now state the deadline condition explicitly and test both sides.

The audit closed 138 of 138 field questions on the 23 recall programs. A conditional move in another control kept the state proof and left the public value open.
