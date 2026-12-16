# Sprint timing desk

Written before the first Gamma invocation. Docs used for authoring are the language quickstart, compiler README, runtime README and first 15 minutes. The compiler was built from the current study snapshot.

A meet organizer wants a single board per heat. Ask independent timers for lanes 1 and 2 on the same heat. Both return elapsed integer milliseconds between 1 and 86,400,000. Either answer can arrive first. No live timers.

1. Read the correct heat and each lane once. A timeout sends the result to manual review. A terminal timeout can retire the other pending read.
2. Never publish a winner before both readings arrive. No tie-break by arrival order. Finish when both arrive.
3. The lower elapsed time wins. Equal times mean a tie. Show the positive difference in milliseconds, or zero for a tie or manual review.
4. The answer must be independent of arrival order. Replacing the code with an equivalent spelling is safe. Changing what is published matters even if control flow agrees.

Controls chosen in advance

| Edit | Risk |
|---|---|
| Equivalent comparison by reversing operands | avoid an invented regression |
| Ask both timers for lane 1 | two different requests, same body |
| Re-enter instead of stay after one reply | the second pending read is lost |
| Reverse the winner on one arrival order | observational race |
| Reverse the comparison on both orders | consistently wrong winner |
| Replace strict comparison with non-strict | tie mishandled |
| Report the opposite public label | same transitions, wrong answer |
| Distort the margin only for a 60,000 ms difference | uncommon numerical error, both orders |
| Force an intermediate overflow at a large legal difference | universal integer safety |
| Publish a winner on timeout | missing required response |

Start with no contracts. First try the static checker and ordinary single-file review. Then compare each edit to the original using the two-file review. Judge the text a human gets, saving machine-readable evidence separately. A changed behavior alone does not identify the correct outcome. A warning about possible failure counts separately from a reproduced wrong answer. Unverified is different from a false claim of equivalence. Independently drive generated code for both arrival orders. Only then try owner rules.
