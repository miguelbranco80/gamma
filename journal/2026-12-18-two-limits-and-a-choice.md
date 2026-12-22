# Two limits and a choice

18 December 2026

The original cold store review missed two true conditions. It tried to explain the whole calculation with a single equation. That worked for versions taking the smaller or larger number, and one always taking the latest order. Two programs outside that family were particularly useful.

Version a uses the original order to make a decision about the current one. It still always sends one of the two current values. Version c subtracts one crate for some exact fits. It always stays within both limits. Nobody should read either fact as approval.

We separated the questions. The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-proof.mjs) checks whether a committed write can be above or below each number and whether it can differ from both. It uses every site, including both arms when separate branches queue a command. An impossible issue path supplies no comparison. We also check the numerical claims directly against the commands in SQLite examples.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/relations.test.mjs) now finds evidence for all 17 true conditions. This is a rerun after opening the scoring key. It measures proof coverage. It says nothing yet about how easily a reader will spot the ten broken conditions.
