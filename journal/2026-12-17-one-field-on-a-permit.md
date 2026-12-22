# One field on a permit

17 December 2026

The bike crew asks whether the permit is for this order. A test
with either a perfect permit or an unrelated one cannot distinguish
a check on the job alone from a check on the entire order.

The [mixed comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-part-of-the-reply-changed-the-decision)
changes one response field at a time. In the [job-only edit](../04-bench/exp12-transfer/README.md#can-a-different-van-get-a-permit),
changing the van kept “Held”. A different job led to “Call dispatch”.
Both the direct service reply and the history lookup had this
behavior. On another program the two fields were a locker lease
and its station. The check also followed a press quote through a
later alarm to see whether a booking was attempted.

I wanted a check on the check. Replacing the reply at dispatch with
a different lease can preserve the selected exit. The test still
has to notice the substitution, otherwise we do not know which value
was tested. Another control changed the committed booking.

Nineteen groups of comparisons survived [a fresh run](../04-bench/auto-holdout/README.md#will-it-offer-every-load-that-fits)
on the analyzed historical sources. Five versions of the same
reservation program all showed different outcomes on matching and
different holder IDs. Just one reversed the intended meaning. An
example reveals a choice. Only an independent expectation can tell
us whether the choice is wrong.
