# Sixteen from ten

18 December 2026

The greenhouse starts with ten litres. After readings of six and two the next request asks for eight. The original refuses. The reset version accepts. Both end with two on the display. The [receipt book](../04-bench/greenhouse/oracle.mjs) records totals of eight and sixteen. Looking only at the last view misses the extra command entirely.

A partial delivery pulls the other way. Ask for six and receive two, then ask for three and five. One version charges the amount requested and stops at five litres delivered. The original delivers ten. Reversing two guards without changing their meaning preserved every tested result.

I wanted to check the [new equations](../04-bench/greenhouse/check.mjs) against more than generated examples. The independent pass reopens each database, reads the actual settled requests and final state, and checks the declared arithmetic against every step recorded by the host. Rerunning both Z3 files on all four versions agreed. The gardener's separate rule still flagged five of the 32 scenarios.

Finally we gave the original machine an inaccurate adapter. Six requested, two measured, six reported. Four left according to the program, eight according to the meter. There is a precise limit here. The proof predicts the calculation on the report correctly. The person connecting the pump still needs an independent way to check the report.
