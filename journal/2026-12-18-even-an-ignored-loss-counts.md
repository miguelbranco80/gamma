# Even an ignored loss counts

18 December 2026

An independent [lamp experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/lantern.test.mjs) asked what a customer can read after a timeout on a lighting command. A first decision can start from two different places. One retries. The other has a two-second alarm. If it explicitly stays put on timeout, the alarm can report `dark`. If it ignores that timeout, the same thing happens.

The earlier [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-answer-proof.mjs) started tracking losses only at an explicit handler. It excluded `dark` in the second program because it considered the retrying handler alone. That answered its stated question about handled events. It gave a reader the wrong impression about what the program could display after losing a write reply.

We now start with the checked set of states that can hold the request. An ignored loss consumes the live claim without changing the saved state or timer. Every next decision from that state is included. A separate test checks a program with no loss handler at all. Treating every following reply as possible can keep a question open even when no request remains. That is a place to improve precision.

The new controller tests use actual SQLite settlements and reopen the database. I also repeated the [historical check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/loss-answers.mjs). All 1,100 solver answers agreed and the 235 exclusions in 798 questions were unchanged. That corpus alone did not expose the distinction.
