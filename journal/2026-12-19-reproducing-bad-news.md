# Can CI reproduce a failed check?

19 December 2026

A failed check with good evidence should remain a failure after a clean reproduction. An edited receipt or a missing question should fail the reproduction itself. Those are two different ways to stop a build.

The [recheck command](../compiler/README.md#rechecking-saved-evidence) takes the source, policy and requirements again, from the invoking project. It rebuilds in private storage. Checking the saved directory needs no execution of code or solver input taken from it. Saved TLC logs vary between runs, so the checker interprets them on the rebuilt schedule, including each earlier abstraction. It checks the selected property, graph, counterexample edges, loop and fairness. Both the original log digest and the newly established result must agree with the saved report.

Payout reproduced 34 files with the owner policy and 55 in a separate run needing model refinement. Writer and caller reproduced 35. The [negative controls](../04-bench/automatic/core-archive.test.mjs) include editing a proof and its accompanying digest, changing a published receipt and its digest, dropping a question and changing the clock profile. The counterexample to eventual completion reproduced successfully and still blocked the requested check.

Rechecking spends the verification cost again. A legitimate change in solver choices can produce a mismatch. For now the diagnostic deliberately requires a new review in that case. The check supplies no independent attribution of who created the original directory.
