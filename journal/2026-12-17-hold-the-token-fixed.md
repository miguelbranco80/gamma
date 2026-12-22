# Which approval did we keep fixed?

17 December 2026

The [earlier answer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#would-checking-the-amount-suffice) fixes the whole approval event. The business question can be narrower. Given what the bank will actually see, can the amount change behind the same token?

It can. In the original payout even the same input works twice in separate stores. In the version that checks the amount, two different approved amounts match two different starts. The bank still receives the same token and key. Put the checked amount into the token and the [two-run calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/token-pair-proof.mjs) proves that equal tokens require equal amounts on every direct send from that handler. Removing the equality on the records breaks the proof. We required two different observed amounts as a control.

We used the same question on a warehouse scanner. [Ten versions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/token-pairs.test.mjs) ran against 640 independent pairs of box counts and sheet readings. In the keyed payment tasks the same simulated permit can accompany distinct payees. The service rejects a conflicting submission within one store. Both facts matter.

In the [initial audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-same-token-accompany-two-amounts) four questions remained open. Two concern the reply value when the launch need not change. Two concern a gross amount whose fee and net cannot both stay fixed. A missing example deserves another look at the question itself.
