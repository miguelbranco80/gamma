# When there is no common answer

18 December 2026

We found every one-field contrast in the two-sensor exercise. There were still 32 programs for which the search said nothing. In half of them the two routes always give the same answer. In the other half they always give opposite answers. The four-run experiment needs a receipt on which both routes agree, so those two cases looked identical to the search.

We now ask about [each public field and the whole display](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-view-proof.mjs). Take one immediate answer and one loss followed by a lookup. Hold the saved state, arguments and receipt fixed. Allow the decision clocks to differ. Could the displays disagree if both paths commit? Could they agree? For a shared answer that actually occurred, can we rule out losing it in either direction?

[All 256 programs](../04-bench/automatic/receipt-study/README.md#what-if-the-two-answers-never-agree) matched the independent calculation on both loss paths. A second test put identical text on opposite states. The internal comparison stayed open while the public equality went through. Setting the clocks equal would have made another test look safe even though the lookup can happen too late.

Agreement can still hide an error shared by both handlers. We need independent observations of what went into a command, what was stored and what came back out.
