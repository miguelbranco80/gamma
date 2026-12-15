# Did the observer change the program?

[History variables](../02-studies/verification-coverage.md#can-recording-a-history-change-a-behavior) raised a concrete question. If we add observations for an owner, does every original choice remain available? Two successful checks alone give little evidence about this.

In a disposable copy of `173c423` I changed `Policy::attach` to exchange the bodies of `Cancel` and `ApprovalExpired` in `WaitingApproval`. No application or policy edits. Both verification commands passed, including the checks of inputs, effects, claims and witnesses against the program that had already been changed in memory. Both `report.json` files matched their originals byte for byte. The new [comparison](../scripts/policy-graphs.mjs) found a terminal rejection after cancellation which the ordinary program could never produce.

Separately I changed the TLA+ export to suppress `Expired` at the second payment after a timeout and negative lookup, past the cutoff. TLC still passed with the same 702 states. It now had 1,497 labelled steps instead of 1,498. The comparison detects this at the single affected state. Looking at all histories together would still find an expiry at that stage.

The five ordinary models have 112 states and 350 edges. With policies they have 766 states and 1,647 edges. I compared the reachable graphs in Python first, then added a JavaScript comparison to [CI](../scripts/README.md#does-adding-a-policy-change-the-program), including the split publication decision and 26 fairness groups. This tests the relation between two outputs for these programs. The same wrong decision in both still needs an independent check against execution.
