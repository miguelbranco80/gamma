# A build farm changes its worker target

A controller reads the number of occupied workers before setting a new pool target. The caller can retarget the pool while the occupancy read is outstanding.

For a blind pass, ask what reaches the controller and what each positive reply means. Where does ordinary review answer these questions directly? Separate proved rules from examples. Only the standalone program goes to each single-file review.

Use the automatic review prerequisites, including Node 24, Rust, Java, TLC and Z3. From the repository root, generate the seven programs and review each in isolation.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
here=04-bench/automatic/worker-pool
work=$(mktemp -d)
node "$here/variants.mjs" "$work/src"
for file in "$work"/src/*.gamma; do
  compiler/bin/gamma review "$file" --brief
done
```

For a second pass, try `--decisions` and full review. The separate `key` directory holds the owner policy and SQLite tests.
