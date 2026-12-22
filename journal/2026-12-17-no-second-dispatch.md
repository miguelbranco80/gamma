# Why can the crew take only one order?

17 December 2026

One [recall edit](../04-bench/exp9-field-recalls/README.md) requires
the recorded notice to be zero before it issues an order. The syntax
still has a path back to `Sending`. Our search tried to reach it with
each pair of queued calls. It never happened.

A failed search alone cannot explain why. The [new check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-fifo-exclusions.mjs)
follows all decisions from startup, then marks a particular reply
and follows just the calls that could replay inside it. Both paths
into a successful order keep the notice positive. The stored latest
notice therefore stays positive through the entire replay, including
moves to another yard. As a result a buffered caller cannot return
the machine to `Sending` during this transaction.

The rule now has four real ordered pair examples per success reply.
Three more requested destinations per reply are impossible on fresh
starts. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-fifo-exclusions.test.mjs)
can reintroduce a dispatch through an earlier retry, timer, startup
argument or later caller. Removing those routes from the history
would have made the proof unsound.

The distinction survives the public decision view. It omits the
impossible branch and says why. The underlying conditional graph
stays in the report, and a restored or migrated machine cannot claim
the result. The worker restart variant still needs its own evidence.
