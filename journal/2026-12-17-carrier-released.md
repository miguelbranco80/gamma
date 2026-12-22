# Can a cancelled shipment already be on its way?

17 December 2026

The worker had four restart examples for a small [shipping service](../04-bench/automatic/recovery-timer-writes.test.mjs). None interrupted the two writes. A read had to return the right permit before a timer. Then both writes had to remain eligible on the same path.

I reused the confirmed dispatch inputs. At one second both commands get claimed. The worker can lose power after the simulated carrier accepts the shipment and before either local reply commits. Upon restart Accounts gets an uncertain result. The handler enters Cancelled and the worker retires the carrier attempt. Reading the cold databases with the ordinary runtime confirmed the disagreement between the application state and the recipient record.

One source edit keeps Sending on payment uncertainty. Now the application sees both uncertain results and asks someone to check with the carrier. The difference is observable without naming any expected terminal state in the verifier.

Run `node --test 04-bench/automatic/recovery-timer-writes.test.mjs`. The [nine kills](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-carrier-take-the-shipment) include the four original examples unchanged, two around each recipient and one after settlement. All 43 tests across seven related suites passed. The search follows the managed worker’s order, uses simulated recipients and leaves untested orders open.
