# Booking crates while a depot checks space

A packing co-op asks a depot how many crates fit. A grower can revise an order during the check. The haulier sees the resulting quantity. The operator sees a status.

Read [the starting program](main.gamma) and eight edits as independent programs. Which quantities can reach the haulier after any number of revisions while the read is outstanding? Record which conclusions Gamma checks directly and which require you to combine several decisions. A single-file run gets no expected quantity, policy or prior version.

## Blind pass

Use the repository prerequisites for automatic review, including Node 24, Rust, Java, TLC and Z3. Run from the repository root. Keep the temporary directory for scoring.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
here=04-bench/automatic/cold-store
out=$(mktemp -d)
node "$here/variants.mjs" "$out/src"
for file in "$out"/src/*.gamma; do
  name=$(basename "$file" .gamma)
  compiler/bin/gamma review "$file" --brief
  compiler/bin/gamma review "$file" --decisions
  compiler/bin/gamma review "$file" --out "$out/$name-full"
done
```

If you also compare versions, finish the blind pass first. A changed result normally produces a nonzero exit.

```sh
compiler/bin/gamma review "$out/src/main.gamma" "$out/src/a.gamma" --brief
```

The separate [scoring directory](key/README.md) contains the owner's rule, SQLite tests and an optional audit of examples in the saved reports.
