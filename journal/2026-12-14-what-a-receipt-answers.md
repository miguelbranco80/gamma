# What a receipt answers

The existing Lean export made one part straightforward. It was possible to prove the Payout guard compares both fields exactly and then prove it accepts a wrong ID when the caller already supplied that ID as context. The source of the comparison matters.

I reused the exported test against the recipient's own approval and wrote [a small model](../04-bench/exp8-outcomes/Recipient.lean.in) of the atomic insert. For every finite history of requests it has unique operation keys. Each exact authorized request that arrived is represented and every committed row came from one. This rules out silently refusing everything. It assumes stable approvals and atomic steps and says nothing about whether delivery happens.

I wanted to know what this misses. [The comparison](../04-bench/exp8-outcomes/README.md#what-can-we-prove) checked 259 concrete SQLite histories in Lean, including the most recent receipt. I then changed only the SQL that returns a receipt. It matched on operation and forgot to check the body. All committed rows stayed identical in every run. In 36 histories a conflicting request now received a positive answer.

So there are two useful promises even at a cooperating recipient. We can prove the shape of the committed history under explicit assumptions. Refusing to acknowledge the wrong request needs evidence on the request and response pair. An audit over the original order and final balance can miss that distinction completely. Neither question required a change to Gamma.
