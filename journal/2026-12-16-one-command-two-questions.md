# One command, two questions

16 December 2026

I wanted to review someone else's change without learning the individual switches for every experiment. [One command](../compiler/README.md#reviewing-a-program) now asks two distinct questions.

With one file, tell me what this program can do. Where does the payment permit come from? How many times can it try? Can work continue after a caller leaves? The report can show an endless loop. `ANALYZED` says the inspection ran. Nobody has said whether the service should keep trying.

With the previous version, tell me which facts changed. [The controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/review.test.mjs) include a missing prerequisite, an inverted runtime rule and a computed migration. The last one adds an empty string. It can be harmless, yet it is outside the direct copy check. Even a clean sample of old checkpoints leaves the gate closed.

A proof also needs protection from irrelevant changes. Shifting line numbers and adding one comment passed across all 22 [original implementations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/review-corpus.mjs). Rewriting the fee preserved the proof, and the report still showed the expressions that changed.

What remains unresolved is how much these results tell someone unfamiliar with the domain. A report can be mathematically correct and still leave the reader unable to spot which of two approvals supplied a permit.
