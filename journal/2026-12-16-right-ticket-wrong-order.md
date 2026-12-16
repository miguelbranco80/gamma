# The right ticket on the wrong order

16 December 2026

A wide early quote used most of the path budget before the verifier got to the booking. The second pass reached the two interesting states. That looked like coverage. It had picked a correct receipt for the successful outcome, even in the version missing the order check.

The program itself gave a better target. To reach `Reserved`, two fields must match the outgoing request. The evidence about the third field was open. I let the second pass ask for that one mismatch even if it already knew how to reach the state. The same path and execution budgets apply.

[The four resulting runs](../04-bench/auto-holdout/dispatch/README.md#the-right-shop-and-ticket-on-the-wrong-order) used the exact request and times in the SQLite history. With a matching order both versions reserved. With the shop and ticket unchanged and a different order, only the edit reserved. A second version with the wrong outgoing order can look similar from the receipt alone. The outgoing request still matters.

This is a regression after the edits were disclosed. It improves the automatic question and the evidence a reviewer can see. It does not infer a general duty to repeat every field.
