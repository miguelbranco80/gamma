# A previous release supplies evidence

16 December 2026

A former implementation can supply a useful reference even when nobody has written a specification. The new [comparison command](../compiler/README.md#finding-a-behavior-change) drives both versions with identical inputs. The first difference has a short reproduction, or it identifies a declaration that changed.

Changing the fee in a shared helper changed the first outgoing order. A wrong payment ID in a recovery branch changed the later lookup. We [repeated the latter](../scripts/compare.test.mjs) with normal generated machines and SQLite, closing and reopening the database after claiming the payment. The two releases looked up different IDs. The full payout machine needed a better generator. Trying alternatives suggested by equalities reached an approval that simple strings missed.

A counterexample to the method itself is equally important. Send the wrong payment ID only if `cents * 2 == 24690`. Every named handler ran. No sampled value reached that branch. At 12,345 cents two ordinary builds sent different IDs.

The comparison can discover differences without first predicting which assertions will matter. It still samples data and omits owner enforcement. A guard-only change can therefore be invisible. A changed fee might also be intentional. The report distinguishes a replayed difference, a finite sample and a failed search.
