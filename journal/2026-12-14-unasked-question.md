# A check nobody asked for

I deleted the compliance handle from the original payout and left its request in place. The existing rule requiring a handle for each request immediately failed. I then deleted the request too. All nine properties passed in 32 states. The budget-only payout still had six runtime rules. Nothing asked whether the missing operation ever happened.

[The SQLite experiment](../04-bench/policy.test.mjs) submitted a valid approval early and supplied only the remaining pass. The bank request became available, with the correct amount and key. Swapping the two checks gave the same result. The experiment stopped before transport.

We added [a separate owner policy](../04-bench/exp2-payout/payout.policy) requiring both successful replies and a handled approval at the point a bank request is pending. This uses `seen` on a qualified reply and mentions no internal states. The unchanged program passed in 66 states. Both omissions failed with an initialization, one successful reply and an approval. In a third program I rejected every valid approval. The invariant held, but the required `witness` for issuing payment disappeared.

The [payment releases](../04-bench/exp4-payments/payout.policy) share one policy, and [publication](../04-bench/exp5-publish/publish.policy) retains its rule through a checkpoint rename. There is an instructive escape. Returning Declined to a legacy customer after a successful payment leaves every modeled reply intact. The policy passes. The [view check](../04-bench/observations.test.mjs) fails. A protocol rule and a client promise cover different observations. These are finite checks. `seen` persists for the entire instance, so two rounds needing fresh approvals would require a stronger condition.
