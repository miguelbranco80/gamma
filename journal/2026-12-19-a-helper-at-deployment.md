# A helper at deployment

19 December 2026

One earlier [migration test](../scripts/refine-migration.test.mjs) expected a helper that simply returned its argument to block an upgrade. This was a limitation of the old expression checker. A second helper ignored the argument and returned a different string. Both looked the same in the report.

With the decision evaluator in place, I removed the separate restriction on calls. The identity case now needs a successful solver obligation. The substitution still fails. In a second test the helper belongs to an imported sensor module and receives a pair of readings. It can change the second reading only when the first is 21. Replaying the example checks the complete nested value.

The important control turned out to be a helper that returns exactly the correct pair. Give it an unused argument of type `Scale`, constrained to at most 4096. Pass the last reading plus one. The generated validator rejects 4097 before the helper returns. The same failure occurs on a discarded return value. Both checks now require a concrete `RefinementError`.

The saved context is also available to the proof as a separate typed input. It can justify a bounded calculation. Substituting a context field for a saved reading needs their equality across the stated domain. An initialization that happens to copy one into the other cannot supply that fact for every snapshot.
