# A fact is not a result

19 December 2026

Before the design pause I tried carrying validated integer bounds into induction and replay in a scratch checkout. I rechecked the old logs while designing the [obligation rules](../03-designs/verification-core/obligations.md). This is historical evidence. The change was never shipped and the counts are not claims about a new build.

The small test stored `lots − 4008` or 1, could replace the value on `Next(a)` and divided 123 by the stored value on `Show`. Three safe combinations used the initial bound, a fresh input bound, or both. Three edits used `lots − 4009`, `a − 4009` or decremented the saved value. Each appeared under four equivalent integer validators for 4009 through 8771. The variants used 4009, 3999 + 10, 211 × 19 and strict comparisons to the neighboring integers.

| Recorded outcome | Before | Scratch change |
| --- | ---: | ---: |
| Safe divisions proved out of 12 | 2 | 12 |
| Arithmetic failures replayed out of 12 | 8 | 12 |
| Inferred facts across 29 existing configurations | 411 | 420 |
| Existing site outcomes changed out of 645 | — | 0 |

The 29 configurations include repeated applications. Both runs had 611 proved sites, 19 clock conditions, 9 string conditions, 3 open and 3 excluded. Counting facts would have overstated the benefit.

Two of 142 regression tests failed. The [evaluation](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluations.test.mjs) and [induction](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction.test.mjs) cases deliberately admit no input. The final certificate expected a satisfiable abstract start. A more precise input domain can expose emptiness, which deserves an explicit result of its own.

I would keep the question and the denominators. A useful improvement changes an independently checked conclusion, preserves existing results and explains empty domains. The scratch change did not clear that bar.
