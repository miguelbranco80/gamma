# Which answer is fixed?

The shipment edit made me ask a simpler question. Freeze the real input and the book before one event. Could the words returned to the customer change while the entire rest of the record stays identical?

On [37 SQLite transitions](../04-bench/exp17-computation/strength.md) the proposal allowed this on 34. Z3 and a separate direct evaluation agreed. Many of those words might be deliberately unspecified. I would show a reviewer the actual choices before deciding whether to constrain them.

I then tried the other extreme. It was possible to prove that the whole next record is determined on the warehouse model. The proof separates existence from uniqueness. The independent description took 52 lines against 65 for the corresponding Gamma logic. The cost was concentrated in the decisions about which answer to return. Mathematical induction had very little to do with that cost.

Finally I changed Conflict to Duplicate on both sides. The implementation met the changed rule, and the rule still determined one answer. A pre-existing SQLite expectation disagreed.

The [related work](../02-studies/specification-strength.md) gives useful ways to investigate weak promises. For Gamma I would start by showing a second allowed answer and keeping the old expectations available for review. Forcing complete specifications everywhere would obscure the reason we wanted short promises in the first place.
