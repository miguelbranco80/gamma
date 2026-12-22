# Block printing workshop

A studio runs one class at two tables, each with up to six available chairs.
Every participant needs a printing kit. Up to twelve kits are clean, and the
signup sheet has space for sixteen names. All four counts can be zero.

The instructor closes registration by submitting the signup count once. Seat as
many people as possible, then minimize the difference in table sizes. The window
table gets the extra participant when either table could take them. For example,
one window chair, six aisle chairs, five kits and seven signups should give one
person at the window, four at the aisle and two waiting.

The public roster starts at `Open` with zero counts. The final roster reports
`Seated` if everyone fits, including an empty class, or `Waitlist` if anyone
is waiting. A later submission leaves that decision alone.

## Run the controls

From the checkout root with Node 24, npm and Rust installed, run

```sh
npm ci --no-audit --no-fund
npm run build:compiler
node --test 04-bench/exp14-split/workshop.test.mjs
```

[The oracle](oracle.mjs) tries every legal pair of table sizes for each of
10,829 inputs. [The tests](workshop.test.mjs) compile [the machine](workshop.gamma)
and seven separate [single edits](edits.mjs). For each input they check both the
generated transition and the roster committed by the SQLite client. Each edit
has its own expected behavior. Two change policy, four introduce errors, and
one computes the same split differently. A separate file-backed test checks
rejected counts, persistence after reopening, a swapped pair of host arguments
and a second submission.

## Independent implementation

The [trial plan](../../journal/2026-12-17-two-amounts-before-reading.md)
records the prompt and the original hashes. The author knew the class of
problem and had the language documentation. The verifier received the
Gamma source alone. In a separate test each of the eight programs ran
on all 10,829 inputs. The 86,632 direct decisions and 86,632 SQLite
decisions matched the expected behavior of their own version. That
includes reproducing the four errors deliberately introduced here.

## Read the decision

After building the CLI with Z3 available, run
`compiler/bin/gamma review 04-bench/exp14-split/workshop.gamma --decisions`.
Follow `seated` into the half assigned to the aisle and the overflow
assigned to the window. The [checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shared-calculation.test.mjs)
rerun the calculation proofs for the eight versions. Each has two
actual outcomes in SQLite. For the original, keeping seven intermediate
numbers cuts the decision row from 828 to 506 characters before wrapping.

## Could the class seat more people?

Run `compiler/bin/gamma review 04-bench/exp14-split/workshop.gamma`.
The [automatic comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#could-any-other-pair-do-better)
checks every other pair of table sizes. No candidate can seat more people,
produce a more even split at the same attendance, or give the window table
more people at the same attendance and difference.

The [first prototype](../../journal/2026-12-17-the-spare-kit.md) had
trouble with one edit. A studio that reserves a kit still has zero usable
kits when there are none. Keeping this conditional in the proposed
capacity, then separately proving `waiting = signups − window − aisle`,
recovers the intended description. Removing the kit check entirely
leaves a different theorem about the two chair counts.
