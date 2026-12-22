# Which approval?

16 December 2026

It is easy to tell a misleading story about two approvals. We had an example in which the same `Approve` was followed by different payments. The approval in question queued nothing. It failed validation. The next approval succeeded, and the successful inputs differed.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-variations.mjs) now records the index of the fixed input and the inputs that followed. A useful pair needs two fresh database executions and the same earlier request and reply, or the same caller payload at that index. It can vary later inputs, or an earlier input if it keeps the selected exchange fixed. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchange-variations.test.mjs) check the exact requests in SQLite and include a false solver answer. An observed contradiction must stay visible.

On the 22 stripped programs this added four pairs in payout and one in Pi. Eleven open fields got examples. Eighteen still needed an answer. If the question is whether a *successful* approval can lead directly to different writes, the refusal example gives no evidence either way. We need to keep the narrower question too.
