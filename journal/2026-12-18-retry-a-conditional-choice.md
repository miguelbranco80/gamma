# A retry can remember a conditional choice

18 December 2026

A desk checks a door selection. If nobody selected a door it defaults to number two. If a person chose one, then a timeout should retry that exact choice. Asking whether the stored selection always equals the requested door gives the wrong question. The default is allowed to differ.

The [new proof](../compiler/bin/model/retry-issuance.mjs) takes a hypothetical bad request and its answer. It asks whether entry into the waiting state could make that request possible, or whether any subsequent change could enable it. Every update includes the values it leaves behind. Re-entering the same state retires a request while still setting up a possible future resend.

The [experiment](../04-bench/automatic/witness-replay/required.test.mjs) now proves the bad opening impossible with or without a global equality. A changed first choice or intervening edit opens on attempt two. A changed value saved by the retry opens on attempt three. Removing either a launch or a retry equation from the archived proof makes Z3 find a counterexample. A separate test over the size limit retains the ordinary weaker result.

One limitation is already concrete. An edit that computes a fresh door by testing whether the prior value was one or two can require proof of the stored type's range.
