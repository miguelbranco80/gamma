# A scan fails halfway

The four worker graphs model one instance. The wall-clock test involved many instances but all the database reads succeeded. I combined a rejected adapter with a failing wake query in [the ticket service](../runtime/tests/service.test.ts).

The poll started ticket A, then a simulated store error reading B stopped the scan. A's failure escaped as an unhandled rejection. Ticket C never got a chance. In a second run I held A open. The manual step returned its error before that round had finished. Both tests failed on the version that had passed our full verification suite.

The service attached its error handlers to the array returned by the scan. Throwing halfway through meant that array never reached the caller. [The fix](../runtime/src/service.ts) represents the query failure alongside the outstanding calls so the caller gets the complete list. A poll reports each failure and tries B again next time. A manual step waits for everything it started and reports the first failure. In both runs C now finishes immediately.

This is a real difference between the single-job model and a host serving many requests. Even a correct decision for every individual ticket depends on the service reaching that ticket and observing the work it starts.
