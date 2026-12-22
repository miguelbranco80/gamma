# Which endings did we actually see?

16 December 2026

[Two reviewers](../04-bench/auto-holdout/fresh/conference/app.gamma) can send a paper to an oral session. The model already contained this path when the original execution samples failed to find two eligible reviewers. A report that just said the samples agreed with the model gave no indication of this gap.

The [one-file comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) now uses the spare part of the same budget to combine caller fields. It records which endings actually occurred. The conference search tried 2,084 inputs. It reached all four endings, though only 25 of 36 graph edges matched any sampled step.

Change the oral threshold from nine to 999. Two scores from one to five cannot reach it. The model still allows it. The report says the samples missed it, which is the most the search itself can say. Change the real destination of a high score without regenerating the graph. Now the [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/crosscheck.test.mjs) finds two reviews that disagree with the graph. They also reach the new destination on SQLite.

The [original corpus](../04-bench/automatic/bounds/README.md) still made 89,093 decisions and Lean checked 76 theorems. Every modeled terminal tag there appeared in a sample. That leaves the other branches into those same endings to check.
