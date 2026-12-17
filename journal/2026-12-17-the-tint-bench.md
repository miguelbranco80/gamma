# Which chip did we measure?

17 December 2026

A fresh author used the public docs for `2aff719` to write a [paint shop](../04-bench/tint/README.md). A batch can look fine in daylight and wrong indoors. The board must keep the worse result, including a real zero. After sign-off, staff must release that same chip. An order's upper tolerance is a separate question from the tolerance of any one batch.

The author fixed the [brief](../04-bench/tint/BRIEF.md), the [twenty edits](../04-bench/tint/edits.json) and the [expected observations](../04-bench/tint/cases.mjs) before showing us the results. We kept this material separate from the reviewers. Each edit is against the original, so a single decision or display change can be isolated.

I replayed the 21 programs on all 18 scenarios from the repository root and again from the experiment directory. Both runs matched the author's ledger exactly. Thirteen edits broke 37 histories in total. Seven preserved every observed step. The two host controls matter. The generated machine can send the right codes while an adapter transposes them. A display can lose a real zero after a correct decision. Each host edit broke its assigned example. These finite checks now run in CI. They depend on the supplied meter answers and say nothing about physical calibration.
