# Two copies of the same mistake

The first version of the [CI evidence check](../scripts/outcome-evidence.mjs) verified the experiments' names and results, read the recipient database and reran the independent audit. It still let five of seventeen altered archives through.

I changed the order and its copy in the evidence together. Both agreed and the wrong ID test still failed as expected, even though the experiment now asked a different question. I also removed one of two caller responses for the same authorization. One matching receipt satisfied the audit. That was reasonable for the business rule about the operation, but insufficient evidence that both callers got an answer. The other misses were a missing witness, two empty statements that still agreed and the absent failure of a lookup guard.

The CI check now names the reviewed order bodies, caller counts and claims independently. It reconstructs the statement without attribution from the complete one. It checks the lookup refusal and the reachability evidence. I added an eighteenth control that truncates the model log. [The controls](../scripts/outcome-controls.mjs) rejected all eighteen altered copies of the same successful run.

These checks protect different questions. The business audit can run against a new application without knowing the fixture names or exact number of calls. The CI checks are deliberately particular about those facts because a green experiment should still cover the cases we said we ran.
