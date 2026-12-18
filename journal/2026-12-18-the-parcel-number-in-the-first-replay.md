# The parcel number in the first replay

18 December 2026

The [starter test](../scripts/starter.test.mjs) caught a second regression in the [same run](https://github.com/miguelbranco80/gamma/actions/runs/50311335851). We had made paired examples more informative on the school trip and left an old transcript in the [first fifteen minutes](../FIRST_15_MINUTES.md). The first report a new user would see had changed.

We ran the generated project outside the checkout. The desk receives a missing parcel reply. The previous program says Unknown parcel. The edit announces Printing label and has a new request pending. Previously the tutorial showed only the two answers and the event name.

Now the test parses the initial argument, confirms that the same parcel was outstanding at attempt one on both sides, and checks the new label request at attempt two. That request must carry both the original parcel and the very same operation key. The static checks still accept the edit. The project's independent test and TLC still reject it for their original reasons.

All ten starter tests passed locally. Include the starter whenever changing how paired review describes a replay.
