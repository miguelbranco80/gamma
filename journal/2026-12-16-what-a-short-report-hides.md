# What a short report hides

16 December 2026

We tried to make a first reading cheap. [The short report](../compiler/bin/model/brief.mjs) takes at most eight findings from a regular inspection. The full evidence and the verdict stay the same. How much can someone learn with no spec, example or previous version?

One agent read only those summaries for 49 programs. Another read the detailed reports for the same cases. Both could compare cases. The [two readings](../04-bench/auto-holdout/README.md#what-did-the-short-report-leave-out) took 353 and 3,524 lines respectively. The agents singled out nine and sixteen faulty cases. Neither called an original, refactor or deliberate change a likely mistake. In both counts one diagnosis was an overflow where the author cared about dispatch time. We haven't measured human review.

The short report was good at calling out different IDs and a cutoff that had moved by one millisecond. It often dropped the consequence. A dispatch cutoff one millisecond before the clock looked odd on nearly every radio program. Showing what the worker did next would have helped. A report that swapping two replies changed a field also left the reader guessing how. The next reading should show what changed and what the caller actually got.
