# Knowing the branch left the amount unexplained

17 December 2026

The [event audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-rules-audit.mjs) could check every exit on 26 branching handlers and still leave ten fields unexplained. [The new startup check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/start-rules-audit.mjs) added two more. In one program we already knew exactly when the stock of paper was sufficient. We still could not report the quantity saved on the receipt.

I reused the reader for branch expressions. It suggests an equation for each missing Boolean or number. The [final check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-formulas.mjs) rebuilds each equation from named fields and separately checks every optional read and integer intermediate along its evaluation path. We can now account for 11 of those 12 fields, including an optional scheduler duration that falls back to an hour. The dispatch deadline still needs a relation to the *selected* quote.

An equation may be perfectly true over mathematical integers and useless to a programmer. [One control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-calculations.test.mjs) adds one and subtracts one. Assignment of the largest integer rolls back. The same event ID with one less succeeds. Another proposes subtracting a missing value from itself. The proof rejects both proposals even though their simplified results agree with the original on paper.

The radio station is the sharper test for readers. Two programs consistently save and send either the cut's length or a second more. [Sixty-four SQLite creations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-calculations.test.mjs) exercise both paths. We can recover the difference without any rule from the station. Both calculations are internally consistent.
