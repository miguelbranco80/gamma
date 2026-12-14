# The approval was a number

14 December 2026

A JavaScript adapter returned a Granted tag with the number 123 as its value. The Gamma program declared a string permit. The generated TypeScript interface described a string too. Yet the service consumed the approval and a cancellation attempt immediately became too late. A TypeScript cast gave the handler no runtime protection.

[The runtime decoder](../runtime/src/protocol.ts) treats record fields, numeric domains, variants and nested refinements as part of the protocol. It checks the command group before any member is sent. A corrupted second request therefore cannot cause the first to escape a failed group validation. The [control](../runtime/tests/protocol.test.ts) also sends an invalid response to a live command. Recovery still sees the original dispatched claim.

The goal here is narrower than approving a payment. A fabricated permit can be a perfectly good string. A ledger entry belonging to somebody else can be a perfectly well-formed record. The separate authority and receipt checks in the payment example still matter. The next compiler change has to produce these decoders directly from declarations so each application does not maintain two versions of the same shape.
