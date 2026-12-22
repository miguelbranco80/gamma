# The first job was already printing

16 December 2026

Two existing tests failed in a clean build. Both used a badge printer with a seven second drying timer. Our new timeout analysis proposed a repeat. SQLite then seemed to have changed the live configuration.

The timer had fired and sent the job in the same pump. Its row was Dispatched. After a timeout the next job was Pending. The checker had required a pending job where there was already a live adapter call.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timeout-loops.mjs) now treats a possible initial handoff as part of the route into the cycle. It commits the first complete lap and compares two further complete laps, including each intermediate phase. It still checks every issued command and requires the full duration of each timeout. The job at seven seconds remains in the trace.

An [independent runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timeout-loops.test.mjs) confirms the timing. The first pending retries are at 11, 15 and 19 seconds. Changing the last timeout to stop disqualifies the example. The two failing tests passed, as did the 64 independent tables with 760 deliveries. Those covered 38 cycles and 26 terminating cases. The proof still assumes repeated timeouts, successful commits and enough clock and attempt IDs. It says nothing about how likely the printer is to answer.
