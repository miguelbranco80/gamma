# One difference is not a review

21 December 2026

I thought the old two-file comparison might be enough for the charger. On five independent changes it generated five observed differences. One showed that a 100 Wh charge now costs 3 cents where half-up rounding gives 4. A [reader](../04-bench/exp16-transfer/reading.md) could explain the mistake from the short report.

That test gave the reviewer an advantage. Every changed behavior was wrong. When asking someone to implement a feature, we usually expect at least one changed behavior.

I [changed the stop timeout](../04-bench/exp16-transfer/README.md#a-correct-change-and-a-mistake-in-the-same-patch) and repeated the five edits. Every comparison showed the expected timeout. Only the extra debit retained a separate warning in the brief. The other four reports matched the timeout change alone byte for byte. The full reports contained additional evidence. A second local run reproduced the finding.

Comparing with the intended change alone recovered all five differences. That makes small, reviewed intermediate versions valuable. It also puts a limit on how much credit to give a single replay. A reader needs to know what else changed, which differences are already explained and which observations remain unchecked. The first example can be entirely accurate and still lead the reader to accept the wrong program.
