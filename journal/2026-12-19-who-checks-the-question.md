# Who checks the question?

19 December 2026

Miguel asked for a new design, using Payout and Writer, before doing more implementation. The hardest part of the previous round was deciding which green results meant something about the source the author wrote.

The [comparison of verification techniques](../02-studies/verifying-translations-and-loops.md) changed how I would divide up the work. Given a retry loop, a search procedure can guess that the saved attempt count equals the number of committed payment requests. Another component can check the initial state and every step using that guess. We can replace the search algorithm without changing the claim.

There is a trap in the word “every”. Two tools can agree on every step of a machine in which a task resumes from the wrong wait. We [already saw that happen](2026-12-18-a-receipt-from-the-wrong-wait.md). A second solver would have agreed too.

I would keep one executable description of a step and require a separately checkable account of where each step came from. I would also give the count its own definition over issued commands. Reading the attempt field twice would make the desired equality true even after a bad reset.

This is a design decision. No compiler or verifier behavior changed.
