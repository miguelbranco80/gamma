# Can the desk get the date as its site?

17 December 2026

The [cleanup organiser](../04-bench/litter/README.md#which-site)
noticed a wrong phone recipient in the original short review. Both
readers missed the change to the desk lookup. The program could count
volunteers at the wrong site, then address a perfectly well formed
message about the original site.

The [existing proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/outgoing-facts.mjs) already
asks which starting arguments equal which queued fields. The new
comparison checks the list of issuing handlers and [runs a fresh
instance](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/launch-replay.mjs) with distinguishable
arguments. It requires the committed request, claim and simulated
adapter call to agree. Equality on issuance and a concrete handoff
are separate results.

Both swaps now appear in a one-file review. The [rail tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/launch-fields.test.mjs)
also pass a rider to a field called name. A rule requiring matching
spellings would get that one wrong. A launch guard forcing two values
to coincide blocks a distinguishing example. A rare exception or a
different retry can block a claim about all requests. The tests include
a change in only the adapter observation. That discrepancy fails review.

The field correspondence ends at the handoff. It says nothing about
which row the desk actually looked up.
