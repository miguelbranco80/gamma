# Which facts did the shorter review push out?

17 December 2026

A [transfer](../04-bench/auto-holdout/supply/app.gamma) has more to say than fits in eight lines. A new table about the first stock read took two lines, then a public field equality took another. Two CI checks started failing. I reproduced both locally. The detailed report still had the old evidence.

The [first lookup](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-key-groups.test.mjs) used the right transfer number. A later poll used the origin instead. Seeing only the wrong argument on a retry obscured the difference. The [timing check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/recurrence-timed.test.mjs) lost the evidence for two whole turns through the receipt timer. Moving only the table was insufficient. The public field equality could still cut the second line off either finding.

I kept the limit and the existing assertions. The [short report](../compiler/bin/model/brief.mjs) now presents both findings ahead of the new field and table summaries. The table must fit as a unit. I added a positive check that the stock decision table still exists in the detailed report. All 49 focused tests passed, including the short yard examples.

This is another reason to check what a reader actually receives. Increasing the number of true statements can make a particular review less useful.
