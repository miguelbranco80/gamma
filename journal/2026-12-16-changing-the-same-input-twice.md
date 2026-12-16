# Changing the same input twice

16 December 2026

The earlier [witness test](../04-bench/automatic/witness-replay/probe.test.mjs) contained a real failure that we knew how to reach by hand. The condition was `x + x == "opaque-pairopaque-pair"`. Our search worked backwards from the failed comparison by holding one operand constant. Both operands came from the same input, so changing just one copy could never work for most starting guesses.

I tried reconstructing short chains of appends from the values recorded during search. Holding the other pieces fixed determines a required length and a candidate for the repeated piece. After rebuilding the proposed text we try one input change. An alias guessed from equal values can easily be wrong. Every example still has to commit in an ordinary build and satisfy the complete predicate.

This converted both the witness and the failed invariant from missed examples to SQLite replays. It also found a [three-copy reply](../04-bench/automatic/witness-replay/repeated.test.mjs) containing a supplementary Unicode character. The wider run still reproduced all 35 witnesses across 13 programs.

A new limit surfaced immediately. `x + "/" + y + "/" + x` can require changing two independent inputs at once. The new control supplies the solution to a separate store after the search returns empty. The original program and the verification request contain no hints about how to split the message.
