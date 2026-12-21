# Gamma prototype acceptance

These are executable controls for the [frozen criteria](../../03-designs/prototype-criteria.md). Development results are separate from the final evaluation. The programs do not need handwritten TLA+, Lean or Dafny.

From the repository root use Node 24, npm, Rust with Cargo and Z3 on `PATH`. Install the workspace once with `npm ci`. Build and run with the following commands.

```sh
npm run build:compiler
compiler/bin/gamma verify 04-bench/exp18-prototype/warehouse.gamma --core --require check/stock
node 04-bench/exp18-prototype/warehouse.mjs
node 04-bench/exp18-prototype/search.mjs
```

Each run prints a fresh directory in `gamma-reports/prototype`. The [test helper](run.mjs) builds executable TypeScript, asks the public verifier for named evidence and rechecks the archive.

## Binary search

[Search](search.gamma) returns the first position where a key can be inserted in sorted order. [The executable test](search.mjs) compares it with an independent linear scan for 21,021 short inputs, then checks maximum keys, a 100,000-element array, invalid inputs, invalid bindings and a bad index. Entry validates and copies the list and checks sortedness. Only the loop itself has logarithmic search cost.

## Warehouse

[The program](warehouse.gamma) keeps the [original source](../exp16-transfer/stock/app.gamma) unchanged as an exact prefix. Its `checks` cover creation, every saved stock total, changes to the selected ticket, protection of the other desk, movement of units and the result of each request. A successful transition has to satisfy the whole set of applicable conditions.

[The runner](warehouse.mjs) pins all 16 names. Z3 established them and all 156 listed calculations on the original across fresh executions, under the scalar translation and runtime assumptions in the [compiler guide](../../compiler/README.md#commit-checks). Eight independent histories per version reopen SQLite and check the public view. The proof covers the saved fields. A deliberately wrong host display still needs those independent observations.

Both harmless rewrites passed. Each of the five stock defects left at least one promise unproved. In two additional controls, conservation still held. Returning a shipment to the shelf broke `ship_units`. Saving the old hold while displaying Cancelled broke `cancel_units` and `cancel_ticket`. These examples are why the owner has to describe some intended changes.
