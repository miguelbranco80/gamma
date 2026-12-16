# Can a reader see what the customer sees?

16 December 2026

On the [original print cases](../04-bench/auto-holdout/dispatch/README.md#second-reading-at-d30432b), comparing releases exposed the 11 mistakes and five changes of policy. All six intended refactors were proved within the equivalence check. The single-file verdict identified the arithmetic failure alone.

The evidence underneath changed more than the verdict. In the first reading the short and full reports prompted inspection of three and six mistakes respectively. Two fresh agents each singled out all 11. Neither flagged the original or an intended refactor. They had the requirements and a set of related reports to compare. Their performance does not establish human review time or generalization to a new application.

The short report still hid an edit. It said the program finished in `CheckWithPress`. The customer saw “Call” where the requirement said “Check”. A state name is a poor substitute for a single public view. I rerendered the saved reports with the view visible and confirmed that both wordings appear. The measured miss remains in the results.

A related issue hid an invalid number behind a long predicate. The short report now keeps the number and the input to that step when available.
