# Searching for the saved value

19 December 2026

Consider an input that gets 27 added to it before being saved. A migration changes only the saved number 73,125. Sending that number as the input would miss the change. Fixing both context and state to a solver's example can also fail. They were independent in the typed question.

We can instead ask the ordinary [symbolic search](../compiler/bin/core/search.mjs) to end on an earlier decision whose *output* meets the failed condition. The [test](../04-bench/automatic/core-upgrade-frames.test.mjs) gets an input of 73,098. The old runner commits the desired record. A copy opened with the new release contains zero. Every pre-existing run has the same digest. Changing the extra run breaks recheck.

With no schedule model, the same search reaches Payout's fourth wait. The old code had already issued four commands. The new release resets its counter to one. This is a concrete disagreement even if the next message settles the payment and the user sees no harm.

A successful search for that state can stop exactly where the later consequence begins. The next question is which common inputs would let the two releases disagree on something observable.
