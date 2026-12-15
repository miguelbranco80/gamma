# The third payment request

The five-request cap works. Every bank call in [this experiment](../04-bench/windows.test.mjs) used the same key and amount. Yet I could change six days to eight in one line and get two debits. TLC gave the owner policy the exact same graph, 702 states and 1,498 labelled transitions. The files differed only in the source file name on a generated comment. Both comparisons against the saved time were still locally correct.

I tried four other changes. One changed the cutoff on the retry itself. One updated only the state carried to the next payment. One changed both. The last changed a saved field during reconciliation. Pausing before dispatch of the second payment request found three of the five mistakes. Pausing before dispatch of the third found all five.

The bank in the test commits once, loses the reply and forgets a key after seven days. Lookup times out. The worker closes its real SQLite store with a payment queued on day five and reopens just after day seven. In the original program the runner delivers expiry and asks for reconciliation. In the failing variants the program tells the runner the request is still valid. Both systems followed the revised instructions.

[The literature](../02-studies/verification-coverage.md#an-expiry-date-and-the-lifetime-of-an-operation) distinguishes a date saved once from a timer started again. That distinction can be checked without ticking through six days of milliseconds.
