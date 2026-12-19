# When fairness invents a receipt

19 December 2026

I used a tiny [approval model](../03-designs/verification-core/models.md) to check the shape of the design on paper. A clock with three regions is enough for a valid approval to beat expiry, including the equality case. Weak fairness of expiry is compatible with either winner because approval cancels the timer.

Writer shows the less obvious danger. An abstraction that forgets whether the ledger contains a row can safely include a possible confirmation when checking some safety questions. Now add fairness to that confirmation. The abstract model can force a response that was never available in the real execution. The same loss of information has very different consequences for an eventuality.

I checked the Markdown examples with SANY, adding just module headers and declarations around the two fragments. I also checked the complete approval illustration in a temporary directory. TLC exhausted 11 states for eventual departure and produced `Tick → Approve` at equality for the separate deadline check. These are documentation checks on a hand-written model, without running the Gamma compiler.

This changes what I would accept in a report. Give the model's relationship to execution separately for safety, concrete examples and progress. Name the layer supplying each fairness or availability premise. A finite model remains useful even when the connection is open, especially for producing a short sequence to try on the generated runner.

Keep the existing checks for policy instrumentation and trace agreement. Extend their role to cover the input alphabet, published observations and actual enabled actions. Making an invariant true by cutting its counterexample out of the program would defeat the purpose of an independent owner policy.
