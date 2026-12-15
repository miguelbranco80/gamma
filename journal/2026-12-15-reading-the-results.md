# What did this run actually check?

We asked the command to check two of the six executable predicates in [PayoutFlow](../04-bench/exp2-payout/payout.gamma). The text report distinguished the two. A reader looking only at `runtimeOnly` in JSON saw the names of all six. We had used “runtime only” to mean outside the TLA+ model. Once a separate source analysis existed that name became misleading.

The [report](../compiler/src/verify/report.rs) now lists `runtimeChecks`. The `sendCheck` column shows whether a comparison matched, was never requested, or remains unverified. [CI](../scripts/send-evidence.mjs) checks the statuses against the independently chosen rules and compares the expressions and number of sends. Old readers still see the original `runtimeOnly` rows.

We tried requesting two rules together when just the argument identifying the order was right. The amount changed after a refresh. The [batch](../04-bench/send-rules.test.mjs) stays unverified and publishes no partial agreements. Running the identity check on its own succeeds. Even when both match, a separate temporal requirement can still fail. Read the overall result first, then the specific evidence that supports each claim.
