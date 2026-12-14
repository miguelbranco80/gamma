# The unchecked way to Paid

There is an option that doesn't even need a new contract in Payout. The existing `checkedSend` hook can compare its request with an instruction stored independently of machine creation. I used that hook on the unchanged client and on a copy with the wrong ID hardcoded into the payment. It prevented a call in the latter case. It also caught a wrong ID supplied by the caller, which the in-program equality guard accepts.

The more interesting result came from [reopening the client](../04-bench/exp8-outcomes/boundary.test.mjs). I made the recipient write twice or rewrite the destination. The reply check noticed the bad statement. The durable record still described an unanswered payment. On restart Gamma ran the ordinary uncertainty path. A lookup without a check supplied a receipt and the job reached Paid in both cases.

Applying the same evidence requirement to lookup kept both jobs in Checking. No debit disappeared. Failing closed prevents a misleading claim of success, but repeated refusal needs a way for someone to resolve the incident.

This changes what I would look for when reviewing an integration. Take the success visible to a caller and follow every way of producing it, including recovery. A check on the initial call covers only one of them. The [table of outcomes](../04-bench/exp8-outcomes/README.md#can-we-leave-the-gamma-program-untouched) records which calls ran and where each case stopped.
