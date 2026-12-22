# Finding both offers

17 December 2026

The [print desk](../04-bench/auto-holdout/dispatch/README.md#reaching-the-booking) takes a quote from either shop. Change it to require both and several receipt questions went unanswered. The ordinary reply search exhausted 1,600 decisions. The requirement had nothing to do with receipt syntax.

We reused [the search for saved fields](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#why-could-the-review-miss-a-reachable-reply). Start from the booking and follow the conditions on its earlier decisions. Two offers must be saved before the timer can issue the write. An additional control needs a sender that stays put without changing the record. Keeping the send itself in the search matters. On the two-offer program, 43 decisions sufficed for all 11 handlers. Changing one stored timeout at the SQLite boundary invalidated the evidence.

Another group of programs looked similar until we checked every exit from every state. Five open questions belonged to states with no path from init, even if every guard could pass. A timer in one of those states had a valid declaration but no entry that could arm it. We now check declarations and sites separately.

One more reply was explicitly ignored. In a separate SQLite control, delivery settled the live attempt and left the service waiting without a pending request. Calling that an answered field would conceal a problem. Both ignored and disconnected cases remain in the count, with the reason for each.
