# Keep the payment in the model

I wanted one check for the original Pi and payment mistakes before deployment. The standard model retains the operation name but forgets which payment it carries. I kept the actual commands from the generated clients and wrote a separate [TLA+ recipient](../04-bench/exp8-outcomes/Outcome.tla.in). The same three invariants check both applications. They bound the number of committed rows, require the authorized body and check a positive answer against an actual commit.

TLC caught the wrong ID on the first commit. The blind Pi retry produced commit, lose reply, commit. It also caught the bank inserting twice on one call. Against a recipient that recognizes the authorization, both retrying programs passed and could finish after losing a reply. One interesting trace reached manual review before a delayed delivery arrived. The [Payout test](../04-bench/exp8-outcomes/boundary.test.mjs) reproduced that ordering under a controlled clock.

Then I hardcoded the ID to the correct value for the example. All safety checks passed. So did recovery. The same client failed immediately for the second payment. That is the cost of sampling. A theorem about an exported guard covers arbitrary values, while this check sees the actual decisions for the supplied values.

I would keep the existing language. The [experiment](../04-bench/exp8-outcomes/README.md#can-tlc-catch-both-before-deployment) needed a small table of concrete decisions, a reviewed recipient model and separate evidence from actual runs. The next design question is how much of that work the verification tools can share between applications without hiding the recipient assumptions.
