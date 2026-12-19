# Which Writer are we proving?

19 December 2026

I went back to [Miguel's pinned investigation](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md), the source revision it names and its failure rules. Saying that Writer preserves a prefix is ambiguous. Is it a prefix of stored writes, in-memory publications, returned calls, or the jobs a failure leaves untouched?

The [comparison](../02-studies/writer-observations.md) separates the orders. A held edit and a read can precede a write without occupying slots in the storage call. A receipt identifies a stored part. It says nothing on its own about how the surrounding call ended. If the call rejects after a receipt, a confirmed write can be durable, published and reported as an error.

An earlier Gamma experiment deliberately chose a simpler classifier. It blocks some later work where the original specification distinguishes members of the rejected call from unrelated jobs. Reusing that classifier as an oracle for Pi would change the question. The compiled payments example is narrower still. Every item is a ledger entry.

For the redesign I want two checks. Can the same verifier explain today's queue and match its receipts to callers? Can the same semantics express the larger session history without putting Pi's policy inside the compiler? A positive result on two ledger entries cannot settle the second question.
