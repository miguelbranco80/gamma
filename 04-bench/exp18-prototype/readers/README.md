# Six-person review trial

**Unmeasured.** [Frozen thresholds](../../../03-designs/prototype-criteria.md) · [Facilitator script and answer key](trial.mjs). Give each participant only their own packet. The files in this folder are for the facilitator.

## Prepare

From the repository root use Node 24, Git and the [built compiler](../README.md). The first command checks the [search](search.ts) and [warehouse](warehouse.ts) counterparts against compiled Gamma, on the original and on every edit. The second prints a fresh author directory.

```sh
node 04-bench/exp18-prototype/readers/trial.mjs check
node 04-bench/exp18-prototype/readers/trial.mjs prepare
```

For both tools the question concerns **admitted inputs**. Search must terminate and return the first legal insertion point on a sorted array of nonnegative safe integers. Return the length if every element is smaller. Warehouse must preserve the two desks' rules and public inventory across each committed request. Use only desk 1 or 2 and positive orders and quantities. A hold on either desk subtracts its full quantity, including an exact fit. Refusing a shortage saves the ticket. Cancellation restores that hold. Fulfilment adds its units to the shipped total. Neither touches the other desk. Stale, duplicate and conflicting requests retain the baseline responses. Available units, holds and shipments must sum to the initial stock. Compare the decision on each step. The TypeScript version is in memory. This study says nothing about storage or recovery.

## Count the work

Have checks written before the authors know the changes. Use separate authors from the readers. Give them the same requirements and log their actual person-seconds. In each topic folder the Gamma author adds single-line `ensures`, `invariant` and `decreases` clauses for search or appends warehouse `checks`. The TypeScript author writes `check.ts` using Node assertions and `import ... from "./program.ts"`. Keep executable statements unchanged. The prepared Gamma loop needs annotations before it builds.

Confirm each baseline passes. Review the checks against the requirements and freeze both sets before distributing any changes. Leave maintenance at zero only if nobody spent time maintaining checks. Add later maintenance to the appropriate total without double-counting review time. Never impute authoring time from generated files.

```sh
compiler/bin/gamma verify "$AUTHOR_DIR/search/program.gamma" --core
compiler/bin/gamma verify "$AUTHOR_DIR/warehouse/program.gamma" --core
node "$AUTHOR_DIR/search/check.ts"
node "$AUTHOR_DIR/warehouse/check.ts"
node 04-bench/exp18-prototype/readers/trial.mjs pack "$AUTHOR_DIR"
```

## Review

Assign six distinct people randomly to R1–R6. Give each their directory, the requirements above, the same tool access and no answer key. Each sees twelve changes once, six per tool, three defects and three safe edits per tool. Three people start with each tool. Every change receives three readings per tool. No feedback until all decisions are recorded.

Open the numbered folders in order. Time from opening each change through submitting the decision and explanation, including runs and investigation. Compare the `before` and `after` files. Use `gamma verify program.gamma --core` or `node check.ts` in each relevant directory. Record `bug`, `safe` or `unsure`, the reason and seconds in `responses.json`. A failing example needs an input and consequence. For a safe rewrite explain why the behavior stays the same. A tool result alone earns no credit.

## Score

Adjudicate the explanations against the rubric with tool labels and timings hidden. Carry the decisions back to `explanationCorrect` in `adjudication.json`. Keep raw responses private. Record costs in `costs.json` in the packet root. Only after observing six real human sessions may the facilitator set `sixDistinctHumanReviewers` in `attestation.json`. The script checks this declaration, the complete schedule and times. It cannot authenticate participants or assess the quality of an explanation.

```sh
node 04-bench/exp18-prototype/readers/trial.mjs score "$REVIEW_DIR"
```

The output includes all 36 readings per tool, the split of person-time and the total. Gamma needs at least 33 correct, plus either at most 80% of TypeScript's total person-time or at least four additional correct decisions. Uncertainty counts as incorrect. No human result can be inferred from a successful packet check.
