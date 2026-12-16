# Will the next release accept the old exchange?

A room request can still type check and still have a handler, yet a revised `enforce` rule can refuse one value. The [room example](../../exp6-first-use/rooms/main.gamma) requires the location on each lookup to match the room on the ticket. In a test we add a single exception for `X-73125`. Ordinary stored examples keep working. Gamma can generate the exceptional exchange directly.

## Reproduce

Use Node 24.3 or later in the 24 series, npm, Rust and Z3 on PATH. From the repository root run

```sh
npm ci
npm run build:compiler
node --test 04-bench/automatic/upgrade-guards/admission.test.mjs
```

The [controls](admission.test.mjs) change a helper, flip two arguments with compatible types, add an arithmetic failure and change the validation of a record reply. Keeping the predicate while changing the helper can change admission. A changed guard name or reordered total test can preserve admission.

## Check both directions

The [compiler](../../../compiler/src/compat/guards.rs) starts with two structurally compatible programs. It identifies retained remote operations with rules in either version. For each, it compares command admission first. Then it compares each guarded reply on the same request in the same immutable context, restricting the question to requests both versions admit. A delivery can be impossible because the request itself failed earlier.

The [scalar encoding](../../../compiler/src/refine/scalar/guards.rs) tracks intermediate failures and the actual binding order. The [checker](../../../compiler/bin/model/guard-evidence.mjs) checks the target list again from the generated protocols and replays every satisfiable case on both generated builds. Each query asks three questions in order.

| Question | If satisfiable |
| --- | --- |
| Can both accept this exchange? | Provides a common example |
| Can the previous build alone accept it? | Shows an old value the new rules reject |
| Can the new build alone accept it? | Shows a newly permitted value |

Equality requires a positive example and exclusion of both differences. An empty old domain, an unsupported value, different builds or a solver limit leave the question open. This check targets scalar values and flat records. It excludes local ports and rules about an outstanding local queue.

The old program might never send a value its own rules permit. Protocol admission by itself cannot establish a failed upgrade. The generated guards also say nothing about which reply the service actually returns.
