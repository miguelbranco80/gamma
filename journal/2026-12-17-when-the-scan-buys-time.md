# When the scan buys more time

17 December 2026

A crew can scan before an offer expires and still be too late
for the worker to act. In one [bike edit](../04-bench/exp12-transfer/README.md#why-does-the-same-scan-finish-differently)
it was possible to get almost a second full window. Moving the scan
by 89,999 ms moved the cutoff by exactly as much. The saved deadline
and the offer were unchanged.

We used that difference to propose an equation. [Check it](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/claim-contrast-proof.mjs)
on every route, including replay, before showing it. Time spent in a
state starts at the transition from another state or at initialization.
A transition back to the same state can restart a timer. Assuming that
also moved the saved date would have confused two different edits.

Then we [ran the worker](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/claim-contrast.test.mjs)
with the earlier and later requests. A claim at the original deadline
gave one expiry and one call to the adapter. Even a live claim just
before the extended cutoff could expire before handoff.

The older locker pickup and depot examples also showed this difference.
A service that deliberately gives each confirmed reservation its own
delivery window could do precisely the same thing. We can show the
extra time without deciding who should get it.
