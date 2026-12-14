# A valid string arrived for the wrong customer

The numeric permit [failed decoding](2026-12-14-approval-shape.md). I replaced a posting identifier with a string of exactly the right type. That changed the result.

I submitted two payments with the same local ID and different customers. The fake bank durably posted both. I returned B's posting on both calls. Reading the new view immediately showed B's reference on both tickets. Neither had reached storage. The later receipt check would have protected the final Paid result, but a client had already read another customer's data.

The earliest public observation determines where the check belongs. At the bank boundary we still have an original request, a trusted attempt identity and an independent table of accepted payments. Once we save just a string in the frame we have lost that comparison.

A [small adapter wrapper](../runtime/src/checked-send.ts) keeps a detached request, captures the caller before invoking transport and requires explicit approval on both sides of the call. In the [runtime test](../runtime/tests/checked-send.test.ts), the transport changes its argument and its context to match a different response. The check still sees the original caller. A promise accidentally returned by a check also fails.

This moves a responsibility into the trusted adapter. If the provider cannot authenticate its answer, checking that it echoed a field we supplied is weak evidence. The example needs a separate record that the transport cannot silently replace. The same concern applies when a lookup recovers a posting after a crash.
