# Knowing the text

The [five queries](../02-studies/word-equations/README.md) helped separate three questions about the [Pi formatter](../04-bench/exp7-pi/proposal.gamma). Can a caller supply a pair on which the message differs? Does the message always follow the recipe? Can the message identify the pair?

Z3 produced a repeated pair on which compression changes the result. It also showed that copying the first argument twice is harmless inside a branch where the two are equal. Comparing both branches independently would refuse that second program. A conservative refusal needs its own verdict.

For ordinary concatenation I tried a smaller argument. My local Lean 4.22.0 probe interpreted literal characters as numbers, variable positions as arbitrary sequences and concatenation as list append. I proved that flattening preserves evaluation. The check for a regrouped expression closed with no axioms reported. Replacing the last input by the first left the equality unsolved. This was a hand-built probe. It still needed a connection to the actual expressions at the write and receipt lookup.

Finally, even perfect agreement can leave two distinct pairs with the same text. The Pi example carries an ID and stores the original pair too. Treating the message itself as an identifier would require a different encoding.
