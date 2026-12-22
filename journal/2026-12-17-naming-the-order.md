# Can I give the order constructor a name?

17 December 2026

The [field recall comparison](2026-12-17-notice-zero.md) replayed 17 changes and left two apparently routine refactors open. In one the author extracted `currentOrder(n.number, log)`. In the other they renamed the local state binding in the handler waiting for a search. Neither changed a stored field.

Two [normalization rules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-i-extract-the-order-constructor) now cover those edits. The first checks every actual argument against the helper’s parameter validator, even unused arguments, and checks the fields that will pass through its result validator. It accepts already valid reads. A user predicate or an arithmetic expression that might fail can block expansion. The second gives a state parameter a fresh internal name. It must stop at shadowing declarations. A send that binds its own attempt ID reads the old name in the arguments first.

The [release tests](../04-bench/automatic/release-aliases.test.mjs) compare the 22 sources in both directions. All five refactors proved both ways. No changed decision received an equality proof. The 150 shop histories still match their separate expectations. An edit to an old label reader can preserve fresh behavior and fail the migration check. This pass does not rename durable fields, change a validator or teach a fresh proof about a past checkpoint.

I ran 162 JavaScript checks in this release batch and all 90 Rust tests, including the two TLC experiments run separately. The recovered cases need no new author-written theorem.
