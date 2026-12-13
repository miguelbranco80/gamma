# 2026-12-13 — One owner, several attempts

The [payout sketch](../03-designs/gamma-payout-protocol.md) keeps the familiar states and changes what the handlers are allowed to return. A valid step must account for the old owner, the successor and the precise commands issued together. Accidental counter resets illustrate the difference. An attempt number of one is always in range. It is the wrong successor to attempt three.

I expected the retry call to be the strongest argument for dependent types. Writing it down weakened that argument. A library can seal a payment and expose only a retry operation that accepts the entire value. The caller never gets the chance to mix in a new amount. The better case for a dependent type is a receipt that arrives independently. Even when two receipts agree on amount, one can still belong to a different operation.

The biggest change is what happens to unresolved work. The existing machine can finish by saving a key. The sketch proposes transferring responsibility to another durable owner in the closing transaction. Who will investigate that case remains an operational question. No theorem about the automated workflow should claim a human has investigated it.

The old fixture also limits the migration argument. An amount in a request and a signature covering only the request ID cannot establish informed approval of that amount without further evidence. An honest upgrade can expose this gap. A new type declaration cannot erase it.
