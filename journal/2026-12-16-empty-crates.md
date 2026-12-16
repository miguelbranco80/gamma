# Empty crates

16 December 2026

A fresh author wrote [a crate dispatcher](../04-bench/auto-holdout/supply/README.md), five refactors, four policy changes and eighteen mistakes. They exercised each program against 38 independent schedules with two SQLite stores. A dishonest adapter changed a row while returning the expected receipt. Checking the database separately exposed it.

The compiler at `b955d14` saw only executable source. All 28 inspections finished with `ANALYZED`. The same happened with restart tests. One agent with the short reports marked four faulty cases as likely mistakes. A second with full reports marked seven. Neither put an original, intended change or refactor in that category. These are two observations about agents.

Comparing versions made all 22 changes visible and proved three of five refactors. Giving names to the order and dock checks was enough to leave those two comparisons open. Every result was recorded before reading the author's labels.

Inside one inspection, different checks effectively saw different applications. The ordinary search found invalid orders and never moved anything. The reply checker found a valid scan for six crates. The restart check killed the process nine times without interrupting the write. Passing a real path between these checks could improve coverage with no extra input from the author.
