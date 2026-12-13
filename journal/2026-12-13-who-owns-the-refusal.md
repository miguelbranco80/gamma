# 13 December 2026 — Who owns the refusal?

We went back to a small piece of Writer and took scheduling out of it. Given a mixed list of reads, in-memory edits and stored writes, a regular function returns one outcome per caller. The [experiment](../04-bench/writer-module.md) gave the function two genuine tickets for the same work with different counts of receipts.

Three protections behaved differently. Hiding the constructor stopped a caller from manufacturing a ticket. Restricting effects stopped a print that leaked information without changing a single answer. Neither caught the caller selecting the other genuine ticket. A rule about what *this* caller was owed did. That rule also caught a deliberate fault just beyond the finite test bound.

The exact proof had a cost. A harmless optimization stopped updating a sum once every later caller was certain to fail. The implementation now violated a loop invariant. We were able to repair the proof without changing the public promise.

My strongest reason to use a proof here is the ability to state the answer independently of the buffering strategy. My strongest reason to keep testing beyond it is a database query which drops one receipt. The resulting shorter prefix looks perfectly plausible. The proof still applies to what the function received. The caller was owed a result for what storage actually accepted.
