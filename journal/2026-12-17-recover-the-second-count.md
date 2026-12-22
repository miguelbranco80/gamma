# Can Gamma say which badge was sent?

17 December 2026

The two unresolved fields in the [depot](../04-bench/depot/README.md#where-did-the-wrong-name-come-from) had different causes. The stored vote takes two fields from a larger scanner message. Requiring an exact copy of that message missed a completely specified construction. The outgoing badge comes through several possible return values of a helper. Some inactive alternatives even contain numeric placeholders.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-earlier-vote-did-the-request-use) now checks every field of the constructed value against the independent schema. For text it proposes a short choice and checks the test, availability of each selected payload and equality with the outgoing value. It keeps an unsupported third choice open. Extending this indiscriminately to remote replies displaced an existing check of both possible replies. We kept that path separate.

I ran the [event audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs) across 52 current programs and the twenty depot edits. It resolved all fields on 205 explicit handlers, with 459 source exits, 494 SQLite examples and fourteen additional FIFO trials. The separate question of joint admission for payout cancellation stays open. I ran 209 focused tests, including a [laboratory instrument](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-string.test.mjs) using different field names and altered database writes.

The original now selects the second badge on agreement with the second quantity. The edit states plainly that it always sends the first. An accurate explanation and a correct choice remain different claims.
