# The key has to fit once

19 December 2026

The first core report left four Payout exchange predicates open. Each rule compared a proposed value with a string assembled from a literal and an input. A second issue needed a fact about something constructed in an earlier transaction.

The [string model](../compiler/bin/core/text.mjs) now uses a single function for concatenation across all steps and rules. The solver knows only that equal arguments to this function yield equal results. Every mathematical string has an identity, including a string too long for the runtime. A separate predicate says whether a result fits. The guard can use the fact that it received a constructed value. The calculation that created the value cannot.

Candidate discovery proposes equalities with combinations of immutable fields and literals taken from actual expressions. In Payout, the saved payment key remains equal to the same construction through all retries. The optional check IDs agree with their constructions whenever present. The usual induction pass tests these guesses on every transition.

The [public gate](../04-bench/automatic/core-cli.test.mjs) now reports six proved exchange rules. The four text-size margins remain in the calculation list. In a [label printer](../04-bench/automatic/core-text.test.mjs), substituting the raw prefix on retry reached a veto. Changing only the rule's literal rejected the first proposal. The label was still stable across proposals, illustrating why stability alone says little about its suitability.

Regrouping a concatenation can require a stronger algebra. Even an equality of final strings would leave a separate question about the size of each intermediate.
