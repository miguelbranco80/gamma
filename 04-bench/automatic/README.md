# What can Gamma check on its own?

How much can a maintainer learn about an unfamiliar program with just the executable source? The reference point is `5a59ac6`. Four kinds of information have different costs.

| Input | Question | Example of a limit |
| --- | --- | --- |
| Implementation alone | Can a reply be ignored, a timer disappear, a resource leak or work stall? How many sends can one run request? | Counting requests tells us nothing about what the recipient applied. |
| Language semantics | Which request owns this reply? Which value did we authorize? | Equal strings can stand for unrelated resources. |
| A service's reusable promises | What follows if that recipient remembers an operation key? | A declaration cannot make a remote write atomic. |
| Previous implementation | Can a client tell the two versions apart? | An intentional change is also a difference. |

Track restart and redelivery separately. Test the host and recipient as well as the decision code. An independent example that observes two durable writes is stronger evidence than two outgoing calls. Report observed changes separately from violations. An inconclusive check and an unsupported program both need visible results. A successful run over a finite model only covers that model.

For each proposed check, use controls that should succeed, edits with known consequences, and examples withheld while writing the analysis. Keep the first result before tuning. A useful result tells the reader where to look, which assumptions mattered and how to reproduce it. User-supplied requirements still belong in the ordinary verification job.

## Starting line

[bare.mjs](bare.mjs) copies 26 sources, blanking contract blocks while retaining line numbers and views. There are no adjacent policies, outcomes, examples, companions or generated code in the destination. Four files supply definitions. **All 26 pass `check`**. All 22 executable inputs stop at `E0805` during `verify` without exploring any states. This is a deliberate protection against accidentally dropping a verification target. It says nothing about whether the programs are safe.

From the repository root with Git, tar, Node 24 and Rust as in the [compiler instructions](../../compiler/README.md), reproduce against a clean historical tree. The compiler has no external Rust dependencies. No TLC install is needed for this baseline.

```sh
scratch=$(mktemp -d)
mkdir "$scratch/base"
git archive 5a59ac6 | tar -x -C "$scratch/base"
cargo build --locked --release --manifest-path "$scratch/base/compiler/Cargo.toml"
GAMMA_CORPUS="$scratch/base" node 04-bench/automatic/bare.mjs \
  "$scratch/bare" "$scratch/base/compiler/target/release/gamma"
```

`$scratch/bare/baseline.json` contains the stripped source hashes and individual diagnostics. The list is fixed for this experiment. The text transformation is specific to these examples and checks for unremoved contract blocks and lost public views.

## Independent cases

A second author prepared six applications with 40 inputs and 134 executed schedules, five with changes in the adapter. Of 38 runnable sources, 17 are controls or intentional changes and 21 have an independently observed failure. Two more cases exercise the type checker. These counts and hashes were frozen before evaluating new checks. The implementation authors have not inspected these examples at the time of this entry.

- Corpus SHA-256 `c727ed0cb84b6d0d8fb1b3778d61bdb393b3738de983a28989e1fc83c5c5004f`
- Oracle SHA-256 `bda54d20a8810bd3def65e6761915aa6b65fef76e3f5ba0b2bab5c8d86a20c15`
- Execution traces SHA-256 `b0d1b23a0f9e6b2fe515a238410fb9e431a42577e8ffce108ce4f441ba42f730`

Record the first attempted diagnosis by the compiler alone, later comparisons with an earlier version and the independent observations separately. A suggestion to inspect a reachable state counts as evidence only if the path explains the specific failure. Flagging every edit would catch both intentional changes too.
