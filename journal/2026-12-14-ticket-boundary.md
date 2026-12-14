# Who may reopen a payment?

14 December 2026

The first generated client let the application inspect saved state and deliver events. An internal rename could break a consumer. Someone writing a handler had to remember to associate the request with the authenticated customer. In [Payout](../04-bench/exp4-payments/payout.gamma) we now reserve one immutable parameter for the operation key. The application supplies the authenticated scope once. Each ticket exposes its ID, a versioned read and an explicit cancellation request.

The [test](../04-bench/exp4-payments/service.test.ts) uses the same request ID twice under different customers. It rejects a forged operation and a retry with a changed payee. Cancellation becomes too late as soon as authorization commits, even before the bank call. A failed trace hook leaves the result intact. These are executable checks with a trusted application. The binding cannot tell whether the application authenticated the right customer.

Reads exposed another problem. A migration triggered by the next event can leave completed tickets on the old schema forever. Startup now migrates all owned rows before accepting reads and can roll back a group of migrations. We also give the service one recovery owner. A second process using the same SQLite lock cannot mistake a live worker for a dead one. Low-level store users can bypass that convention.

The narrower API makes the public answer explicit. Whether two releases preserve its meaning still takes an independent comparison.
