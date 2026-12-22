# Which execution actually failed?

16 December 2026

A sensor sample exposed two true statements that made a confusing report. It said the division was safe after checking the reply. It also said execution failed on zero. The first fact included the executable rule requiring a positive reading. The second came from the comparison to the rule-free model.

The [recheck](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/failure-guards.mjs) keeps the original failure. It can report `REVIEW` when each failing sample has a prefix that encounters the same refusal in generated decisions and SQLite. The CI exit remains 1. The report names the actual rejecting rule. Losing a reply to a refusal may still strand the customer.

Keeping only the first refusal would hide real errors. In a [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/failure-guards.test.mjs), zero is refused and one is accepted. Both would cause a division by zero without the rule. The second still fails, so the verdict remains `FAILED`. An incomplete check also retains the failure. This covers sampled histories only.

Separately, the [hosted verification repair](https://github.com/miguelbranco80/gamma/actions/runs/49915058607) and [its successor](https://github.com/miguelbranco80/gamma/actions/runs/49915167989) both passed every independent group and the final required check.
