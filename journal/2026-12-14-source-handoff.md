# A receipt reached the wrong layer

14 December 2026

[The previous study](../04-bench/exp3-embedding/README.md) used thirteen handwritten rules. This time the compiler starts at a [payout task](../04-bench/exp4-payments/payout.gamma) and [a Writer machine](../04-bench/exp4-payments/writer.gamma). Both import the same declaration. The bank posting and the suspended call to Writer commit together. Writer answers its original head through the store. No external callback has a method for completing the local call.

The [test](../04-bench/exp4-payments/handoff.test.ts) confirmed B first. Restarting with A still waiting exposed two different tests of attribution. When I replayed B's old receipt, the Gamma predicate recognized the wrong posting and kept watching. When I substituted only B's ledger entry inside an otherwise matching A receipt, that predicate accepted it. The independent recipient record stopped the commit. Retrying the readonly watch after another restart completed A.

The difference matters. A type can describe the three strings in a receipt. A locally checked predicate can compare two of them against earlier evidence. Only an independent record or an explicitly trusted provider statement can justify the third. Here that trust sits in a synchronous evidence check against a second SQLite database.

The single-machine models cover progress out of two write states. We still need a separate check of the composition and the answer visible through a client.
