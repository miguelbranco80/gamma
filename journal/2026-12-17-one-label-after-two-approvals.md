# Can a reply have two exits and one answer?

17 December 2026

The [payout](../04-bench/exp2-payout/payout.gamma) can finish its second check by entering `WaitingApproval`, run an earlier approval and commit in `Paying`. Counting only the immediate state was wrong. Losing the entire public answer was unnecessarily conservative. Both reads say `"Pending"`.

We now keep the exact table open and check a smaller [claim](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-queued-input-change-the-answer-before-commit). Every tag reachable under any sequence of the deferred kinds must give the same literal answer. A second fact matters when a check fails. A matching reply on a fresh instance implies the corresponding saved handle is present. We check every incoming route and preserve at most one live attempt for this operation. We haven’t established the same implication across upgrades.

In both completion orders we ran the last pass with no queued input and again with an invalid approval followed by a valid one. The latter really started payment. Changing only the public label for `Paying` removed both proofs. A [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-fifo.test.mjs) reversing two SQLite rows also caught a reporting mistake. When the caller sample search itself found the discrepancy, the standalone table check could lose that error. Both ways of supplying the examples now reject the altered history.

Across 49 programs we can answer 414 of the 454 declared questions. Four rely on the fresh-instance restriction. None of this says a customer should see the same thing while waiting for approval and while paying.
