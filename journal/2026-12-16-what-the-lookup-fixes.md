# What the lookup fixes

16 December 2026

What does the bank learn from a key? In [payout](../04-bench/exp2-payout/payout.gamma) the lookup gets a fixed prefix followed by the request identifier. If two lookups carry the same key, that identifier agrees. A later retry still puts it in the approval token. Two runs can nevertheless give different approvers and epochs.

The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-terms.mjs) uses the expressions on every send. It has to distinguish an input used in the current handler from an earlier occurrence remembered by the machine. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchange-terms.test.mjs) refresh one answer before a subsequent write and add a second, less informative request site. Both edits remove the corresponding inference. Another test enumerates 1,024 starts through SQLite, including delimiters and non-ASCII inputs.

In the 22-program run we now have an answer for each of 138 selected scalar fields. Seventy-five were determined by the exchange, 59 varied and four needed an additional equality. This is coverage of those questions. The two fields requiring a common start in payout might need less. The signature comparison itself could rule out two different request identifiers.
