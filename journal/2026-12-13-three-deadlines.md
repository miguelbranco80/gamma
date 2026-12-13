# 2026-12-13 — Which clock did we check?

The eight-day outage test still means something precise. A recovered instance keeps the cutoff and makes no fresh payment. While writing a [contract independent of the machine](../03-designs/payout-contract.md), we found another history. The first payment succeeds and its reply is lost. A second packet leaves five seconds later, gets delayed for eight days and arrives after the provider has forgotten the key. Every local decision can be right and the ledger can still be wrong.

The [runner](../runtime/src/runner.ts) samples the clock before calling the adapter. The [managed client](../runtime/src/client.ts) passes a deadline and an abort signal. The benchmark overview had described this as passing expiry all the way to the provider. We corrected that description. Decision, issuance and remote acceptance are three separate events.

There is a related issue at the other end of a workflow. A timer can remain armed past its due time. An approval dispatched before the pump delivers that timer may win. That is a reasonable delivery-order protocol, but a customer reading “expires after 24 hours” might mean something stricter.

These are deductions from the interfaces and code, without new runtime tests. The proposed policy gives expiry priority and asks the provider to enforce a deadline. Both choices need to be visible when judging a design. Otherwise the language gets credit for guarantees supplied by a stronger environment.
