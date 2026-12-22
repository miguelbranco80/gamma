# What if the task stops before contacting its Writer?

17 December 2026

Three decisions remained outside the caller and alarm audit. Both versions of the payment service and the publisher can stop before the remote lookup returns. The ordinary one-machine replay correctly refuses to open these services without a peer.

We reused the [linked prefix](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-task-stop-before-handing-work-to-its-writer) already used for replies. It binds an actual Writer, creates a ticket and observes the terminal transaction on that ticket. The proof says what the handler does. The example also checks the earlier remote request, its retirement, the input receipt and the empty local queue. We never supply a fake answer from the Writer.

Changing the stored owner exposed an important difference. The runner refused to read the ticket, so the initial search simply reported no example. The raw ownership row still showed a disagreement after commit. Inspecting it when the read fails now makes that disagreement visible. Lost receipts and altered retirement status also invalidate the report.

There are now rules and examples for 115 of 115 explicit caller and timer handlers on 50 programs. These are results for this corpus. Checking what happens on a committed step leaves questions about refused input, reachable histories, remote execution and intended outcomes.
