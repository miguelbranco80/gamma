# Strictly between the dates

17 December 2026

A review of a stock check at exactly 90 seconds showed `Short`. Let the alarm win instead and the result was `Expired`. Was the program still willing to release anything at the deadline?

We now keep a [second caller example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happens-at-exactly-the-deadline) at that exact instant, when we find one with only a single scalar changed. Zero stock reached `Short`. One reached `Ready`. The same timer and history were present in all three SQLite runs. The new check also observes the actual input to the generated handler, so a host change to the quantity invalidates the comparison even if the result looks plausible.

A different question came up at the print desk. We could start an adapter at the first date printed on the quote. Could it start strictly later? The old concrete example left only one millisecond until the cutoff. We now ask for a little room between dates when possible, without changing any proof obligation. On a claim at 10,000 ms, [two separate runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-date-stops-dispatch) reached the adapter at 10,001 and 10,002 ms before expiry at 10,003.

We compared 181 archived programs. One clock example gained an alternative and one of the 22 date reports gained the later call. The owner still decides which boundary counts.
