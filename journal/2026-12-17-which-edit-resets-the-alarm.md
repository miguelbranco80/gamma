# Which edit resets the alarm?

17 December 2026

A hundred early edits in the [cue meter](../04-bench/exp10-cue-meter/original.gamma)
return to Editing a hundred times. The old replay check could list
the destination. The interesting question for an editor is where
the cursor ends up. Even the right answer at commit can conceal
a broken jog if the last gesture was an absolute seek.

The [calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-fold-proof.mjs) starts
at the reply, updates from the previous position and follows one
arbitrary place in the queue. For this program it proves that the
cursor remains between zero and the length after each step. A stay
keeps the alarm. Reentry replaces it. Both can give the same
deadline because all steps use the reply clock.

An independent [SQLite run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-fold.test.mjs)
gave one active timer and 113 cancelled ones. A palette editor
exercised a stay that reads the other channel before replacing it.
Disturbing a calculation or dropping a visit let the solver find a
counterexample. Removing the upper clamp from the program preserved
the calculation and lost the bound.

We checked 61 ordered gesture pairs and 61 longer histories across
16 related programs. Those runs check the connection to SQLite.
The argument about arbitrary lengths still assumes a successful
commit and a representable deadline. It covers one timed destination
without new work. The next order in the field recall example needs
an argument about which earlier update supplied its payload.
