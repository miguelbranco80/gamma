# Can this code keep retrying?

16 December 2026

It is easy to be reassured by a finite retry count. A handler could still cycle without issuing another request. And processing one alarm and then waiting forever also gives a finite count. I wanted to distinguish those outcomes in the report.

The [source proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/ranking.mjs) asks what an infinite sequence of committed handlers would require. Some routes must occur again and again. They must connect back to one another. Their integer updates must allow that repetition. If a step always raises a counter while it is below a fixed bound, and no recurring step ever lowers it, that step cannot recur forever.

In payout, this argument works for the retry even if the bank keeps timing out. Resetting the counter loses that proof. Cancellation depends on stronger assumptions. We list them separately.

Of 22 programs, six exclude infinite sequences with no delivery assumptions. Ten more do so under the reported conditions, which can include recurring service answers. Six remain open. A [separate experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ranking-matrix.mjs) exhausts 64 three-value timer programs in two spellings. It needed to rule out impossible adjacent transitions to settle three tables per spelling. All 38 cycles per spelling remained open.

The conclusion still permits a job to make its last successful decision today and sit there forever. That is why we keep [the wait analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#do-answers-end-the-loop).
