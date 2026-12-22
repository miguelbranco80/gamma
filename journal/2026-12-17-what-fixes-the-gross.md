# Can the gross change on its own?

17 December 2026

The first [record comparison](2026-12-17-hold-the-token-fixed.md) insisted on a changed launch. That ruled out an obvious experiment. Start the same order twice in different stores. Give the approval request different simulated answers. Only the permit changes in the resulting command.

The gross amount needed a different approach. The search tried to change one field without changing the others. To see whether this was possible we asked about two arbitrary executions of the same issuing handler. We held some of the other projected fields fixed. Including the entire order would make equality true by construction, so the target and the enclosing record are excluded.

In both versions the [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/token-pair-proof.mjs) needed only matching fee and net. Removing either equality permits different amounts. Replacing the net calculation with a constant let SQLite reproduce a difference on the first bank request. The [service controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/token-pairs.test.mjs) independently exercised thirteen amounts per version, including the largest allowed value.

This closes the four questions from the previous audit. The denominator matters. Ten questions qualified on four of 52 programs. The result says nothing about arbitrary fields in the other 48, or which amount a particular person intended to authorize.
