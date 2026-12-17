# Loan office intake

An institution lends a work on paper after both approvals arrive in a single notice. A separate custody handoff starts the loan. The borrower sends relative humidity readings between 0 and 100 inclusive. The loan desk sends one courtesy reminder to the borrower after 14 days if the work is still away when the alarm runs. This notification can be lost. A reading never extends the term.

At physical check-in the lender takes custody immediately. A read-only query asks conservation for the report under the accession and the check-in receipt. Any missing report, timeout, broken seal, unsound work or reading above 60% hands the case to staff. Otherwise the work returns to storage. This service ends at storage or handoff to staff. It does not decide how staff should handle a damaged work. A public card gives the phase, current custodian and peak excess in whole percentage points. A later dry reading leaves a previous excursion on the record.

## Planned independent revisions

Each revision is one change from the initial program. All expectations use the unchanged loan office procedure except where a policy decision is explicit.

| ID | Change | Expected observation |
|---|---|---|
| A | Test the two approvals in the other order | Same decisions for all four combinations |
| B | Write the maximum as a test of the old reading, with branches swapped | Same maxima, including ties |
| C | Adopt the shorter seven-day reminder policy | A message on day 7, none on day 14 |
| D | Adopt the stricter 55% limit | A peak of 57 shows 2 points and requires staff even with an intact, sound return |
| E | Carry the latest sample as the peak | 74 followed by 45 loses the 14-point warning and can incorrectly return to storage |
| F | Re-enter the active loan when saving a reading | One reading on day 6 postpones the day 14 reminder to day 20 |
| G | Carry the unmodified loan slip into inspection | Card still assigns custody to the borrower after physical return |
| H | Use the accession in the receipt slot of the lab lookup | The real report under its receipt goes missing, forcing an unnecessary staff handoff |
| I | Subtract the reading from the limit in the excess calculation | A high reading commits but the public card becomes unreadable because the result is negative |

The independent host supplies different institution codes and identifiers, controls the clock and responds from its own small report register. It will close and reopen actual SQLite files across key stages. It will check the expected procedure and the specific changes above using the published client, the card and actual adapter calls. Program review and comparison come after those checks are frozen.
