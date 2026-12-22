# Which of two identical sends failed?

17 December 2026

In the [Printer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-multiple-payload.test.mjs), I gave two integers to a program that sends each to the same service on the same line. Both caller fields admit 713. Neither outgoing label does. Review already showed a failed execution. The joint admission check couldn't say which send failed. It expected to see a list of attempted requests, but the generated program never got that far.

The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-multiple-payload.mjs) now observes the IDs allocated as calls are built. It needs a valid input, the first failing evaluation at that exact site, the same exception on an independent build and an unchanged SQLite snapshot. A separate replay puts the caller in the inbox before `Open`. Its failure rolls back the opening decision and leaves the caller waiting. The original timer survives.

I ran the tests and `gamma review` on four variants. The guarded version reports both sites, including two distinct FIFO failures. Moving the constraint to the caller removes the outgoing failure. Requiring exactly 713 instead makes the search supply 713 as the first argument to reach the second. Changing the host's input check, allocation order, exception, validation, inbox or timer invalidates the evidence.

Removing the otherwise redundant guard still gives a failed review. It loses the two site-specific explanations because that pass uses the guard inventory. This is a limitation of the checker. Users should not need a redundant assertion to get the same diagnosis.
