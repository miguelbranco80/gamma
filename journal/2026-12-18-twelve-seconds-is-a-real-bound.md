# Twelve seconds is a real bound

18 December 2026

The radio checker could explain the publication and still could not
rule out a track of zero seconds. The [earlier work](2026-12-17-reuse-the-premise.md)
eliminated unresolved solver calls. It left a model in which any
natural number could arrive, including zero.

[Direct and deferred caller events](../runtime/src/sqlite-store.ts)
go through the generated validator. I used its supported integer
conditions on the active leaves of a caller payload. No saved field
gets this assumption. The final certificate checks that each premise
is necessary for a validated input. An [extra control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction-inputs.test.mjs)
raises a proposed lower bound from 12 to 13. The induction could use
the stronger premise, but the final check finds that the validator
admits 12. With validation bypassed, an actual store can contradict
the saved bound.

Across seventeen programs the count went from 15 state facts to
629. Many of those are related inequalities. The useful result is
that all three saved lengths stay between 12 and 1,200 and both
published fades stay between zero and ten, through any number of
updates in the model. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction-input-audit.mjs)
checked 73,593 claims on 2,805 stored states. Of 459 length probes,
204 were admitted and 255 rejected. None contradicted the model.
