# Five bank requests, one payload

16 December 2026

The [queue counter](../compiler/src/verify/coverage/automatic/requests.rs) allowed five bank requests. The [source pass](../compiler/src/verify/forward/lineage.rs) identified an incoming approval in the payment token. Neither fact alone settled whether the retry could contain a different token. Even the number of approvals had no finite bound.

The useful distinction was which handlers could supply data. A rejected approval can log the rejection and keep the previous state. Only one accepted approval can supply the payment, whether it arrived directly or through replay. [Combining those counts with the full request expressions](../compiler/src/verify/coverage/automatic/recipient.rs) gives at most one distinct bank payload in the checked graph, with no owner-supplied invariant.

[The test](../04-bench/automatic/recipient.test.mjs) ran five requests through generated code, then delivered each twice to independent SQLite tables. Remembering complete requests produced one receipt. Counting every delivery produced ten. Changing only the retry key raised the first count to two. Deleting the recipient's remembered keys after the first request also produced two receipts with the original code. Gamma can calculate the implication of each recipient rule. The recipient still has to honor it.

A separate scanner exposed the other limit. Reusing a single answer gave one payload. Repeating the scan on every loss allowed fresh values. No finite limit followed from identifying the source as `Scan.read::Item`.
