# Between claim and handoff

16 December 2026

Our first [restart experiment](2026-12-16-the-other-read-is-still-out.md) got all the way to the shop. It still missed the edit that used only quote expiry as the cutoff. The time between queuing and dispatch was zero.

The source already carries both dates. The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/request-dates.mjs) asks how each write's cutoff relates to its projected dates. On the original it is the earlier date. One program among 23 always uses quote expiry. Each program also reached a claimed write with either date first. That included the variant requiring two offers.

We gave the worker a one millisecond pause. The booking was durably claimed at 10,000 milliseconds. Pickup was at 10,001, expiry at 10,002. The original emitted Expired at pickup and the edit called the simulated shop. Both stopped at expiry. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-dates.test.mjs) include a second clock advancing when the database shows a dispatched row. They change ordering, request data and the saved lease. They also check cases where the service guard prevents a handoff.

A comparison between dates tells an editor what the program enforces. It cannot decide whether “pickup” is a hard cutoff, a preference, or simply information the shop needs.
