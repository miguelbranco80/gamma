# The interface allows zero. Does the program ever send it?

18 December 2026

A rule that divides 120 by a case count had an immediate counterexample at zero. The [freight program](../04-bench/automatic/guard-calculations.test.mjs) can ask for a quote for five cases on every order. In that version, strict verification was asking the programmer to defend against a request the program could never make.

The [second query](../compiler/bin/model/guard-calculation-source.mjs) asks about every place the machine can send a request for that operation. Bind the actual arguments to the interface, keep the context of that same invocation and allow every well-typed reply that passes the earlier checks. Require the projected branch choices and assignments to agree with the source. A solver must find a possible invocation and exclude arithmetic failure over the entire union. Having no candidate sends earns no credit.

The constant request now passes even though the raw protocol example still throws. The proof works on a reply rule using the original request too. The next test sent the supplied count when positive and three otherwise. Changing either branch to admit zero stops the strict job. Keeping five fixed while dividing by the difference between a quote and five leaves a real question about the answer.

The distinction matters to readers. [Both pieces of evidence](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-evaluating-a-rule-itself-fail) stay available. A typed example by itself says little about whether a customer could encounter that error.
