# Checking the archived restart

The normal [CI run](../scripts/verify.mjs) now checks Payout, the Pi proposal, the parcel starter and reservations with the same command as a user. The owner files and the recipient model template are pinned outside the implementation. We still run the [earlier experiment](../04-bench/exp8-outcomes/README.md) independently.

[The evidence reader](../scripts/verify-outcomes.mjs) requires all named control claims, both completed TLC searches, the submitted arguments at each compiled send and a single-write bound. It checks the SQLite files against the authorized examples and the returned histories. The interrupted write must have a live claim before the restart. The matching row must already exist. The lookup must run under the replacement boot, and the final ticket and receipt must agree.

In a local run the four programs checked 3, 2, 4 and 8 argument copies respectively. The recipient models reached 36, 36, 30 and 36 distinct states. We observed 16 successful executions for eight independent examples. For each application we changed six private copies of the evidence. A settled claim at interruption, a recovery under the wrong boot, an empty recipient at interruption, a substituted receipt, a missing TLC result and a blank owner file all failed.

These controls establish what the published evidence reader will reject. They cannot attest that the live provider behaves like the model. The CLI's independent history audit is useful precisely at that boundary.
