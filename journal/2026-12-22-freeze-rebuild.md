# Freeze the rebuild goals

The [previous evaluation](../04-bench/exp18-prototype/results.md) accounted for the entire verification tree. Most of the tree survived. Miguel asked whether we had actually removed the accumulation of case-specific algorithms. We had shared some important proof rules, but the review command still imported 129 modules directly from the model directory. We had treated preserving all the discoveries as part of preserving the guarantees.

The [new goals](../03-designs/rebuild-goals.md) draw a different boundary. The owner decides which properties must survive a change. A model or a heuristic can propose a question or an example. An installed verifier with the owner files and no Advisor must still be able to check everything the owner accepted. A proof hint may be generated automatically, but it must survive the same checks as any other candidate.

Keep the old release list and the independent transfer inputs fixed. Record retired diagnostics openly. Removing a reporting feature cannot turn an unanswered requirement into an approval. Count the code in the new tools as well as what remains inside the verifier.
