# Where did the host put the episode?

17 December 2026

Two programs produced the same Gamma decisions. The second host wrote the station under the episode column. The service still returned a well-formed receipt. The [earlier check](../04-bench/delivery-audit/copies.mjs) needed a named mapping and an operation stamp for a shared recipient.

We tried a narrower environment with less input from a person. Give the [observation harness](../04-bench/delivery-audit/README.md#which-request-fields-reached-the-recipient) one fresh recipient table, one instance, one write method and a reference release. It matches dispatch records to the durable outbox, then learns which recipient column agrees with each String or integer across the reference runs. Keep that mapping fixed. Refuse an ambiguous match. An operation stamp is unnecessary only while we know there is no other writer.

In 357 camera histories the observer found all ten wrong episodes. In 4,864 phone histories it found all 246 changed team counts and one double delivery after a lost answer. It kept 38 calls without a visible message separate. The [controls](../04-bench/delivery-audit/learn-copies.test.mjs) include the payout ledger and process death before the reply.

A hardcoded episode passed every original camera run. Once we varied that input the substitution became visible. The harness now reports unvaried fields. Another writer can manufacture apparent agreement. This is a regression check with a trusted reference, a complete observation table and disposable inputs. It neither certifies the reference nor proves what happens on untested inputs.
