# 2026-12-12 — Where the promise lives

The [prior art](../02-studies/evolution-and-identity.md) changed my view of flat states. Workflow research already distinguishes whether a new definition admits an old history from whether a client interaction remains correct across the change. Camunda's timer example shows how an explicit migration can preserve or reset a timer. Either can be intentional. The language cannot infer the promise from a state declaration alone.

Two local experiments made the distinction concrete. The [payout probe](../04-bench/exp2-payout/README.md#request-identity-across-instances) submitted the same request under two instance IDs. A provider that checked parameters caught conflicting amounts. After eight days, both simulated providers could settle the original request again. Gamma and TypeScript agreed throughout. The existing outage test still passed because it resumed one instance. This points to a shared admission rule.

The [client probe](../03-designs/evolution-decisions.md) went the other way. Renaming a state looked internal to the workflow, but an existing TypeScript consumer observed the tag. Changing the observer to follow the rename would have hidden that break.

The five-release comparison now separates what clients see, what the provider can establish and which mistakes the language catches beyond a common library. Its independent observer also needs tests of its own.
