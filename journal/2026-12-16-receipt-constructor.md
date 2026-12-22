# Which result did we return?

16 December 2026

The transfer task can return Paid with an approval and receipt, or Cancelled. A public view can hide a change inside Paid. The first receipt comparison stopped at the outer terminal state because it couldn't account for every stored field.

We kept the general induction and observation plans unchanged. A [separate projection](../compiler/src/refine/scalar/induction/returns.rs) for receipts can see the constructor written at a return. It describes exactly the payload belonging to that arm. The consumer cross-checks the complete layout against the executable wire schema. An indirect value or a missing field still prevents this proof.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-variants.test.mjs) vary the result tag, an identifier and an amount. They also reject an example stopped by a guard or a division failure. The hidden changes appeared only at a particular receipt and needed another SQLite execution.

In the 99 program survey this closes one of two missing representations. Of 66 matching timeout comparisons, 62 now have an agreement proof and three show a public difference. One task assembles text that remains opaque. The separate restart survey has one fewer complete pair. Both the normal and restarted transfer checks now pass. The service still has to supply a truthful receipt.
