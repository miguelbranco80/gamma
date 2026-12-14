# A handler in another state

14 December 2026

One line of [release 2](../04-bench/exp4-payments/payout-v2.gamma) maps the saved Posting frame into the new Posting frame. We changed the destination to Looking. The fields have the same types, including the saved approval. The compiler accepted the change. The new program still declared the bank operation and knew how to handle all its replies in Posting.

The [test](../04-bench/exp4-payments/release.test.ts) stops before dispatching the original payment. On upgrade, SQLite still holds that payment command. The new Looking handler can accept a lookup result. It cannot consume the answer to a post. Checking the global operation name misses this case. In generated code, a scoped reply that belongs to a different state can take a silent fallback.

The compiler now records each explicit handler in the decision tree with its Gamma source location. The store checks those handlers against outstanding deliveries before committing a migration. The broken release refused to open. The working release reopened the unchanged command and sent it once.

This check helps an operator with real suspended work. It says little about an empty staging database. To reject a break before deployment we also need a comparison against the actual previous release and its possible suspended obligations.
