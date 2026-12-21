# Build farm coordinator

[Build](app.gamma) runs the code and asset pipelines of an immutable build
plan in parallel. Each starts at index zero with an empty base. A stage
extends its own previous bundle. Whichever pipeline finishes last requests
one package from the two final bundles. A slow asset job needn't block
the next code job.

## Check and build

From the repository root with Rust, npm and Node 24 or newer installed,
run these commands. The compiler checks and TypeScript generation passed
locally during authoring. The scenarios below describe expected behavior.

```sh
npm run build:compiler
src=04-bench/exp16-transfer/build/app.gamma
out=gamma-reports/trial16/build
mkdir -p "$out"
compiler/bin/gamma check "$src"
compiler/bin/gamma build "$src" "$out/app.ts" --local
```

## Driving a build

Use the [generated client](../../../runtime/README.md#using-a-generated-client)
`createBuild` from the generated file with a SQLite database and two
`Farm` methods. Use a fresh instance ID for each build. For example,
`client.create("b1", { plan: "rev7", codeDepth: 2, assetDepth: 1 })`
requests three stages and a package. Supply a nonempty plan reference
and a depth from 1 through 64 for each pipeline. The plan identifies
the source snapshot, configuration and ordered recipes on the workers.

| Worker method | Successful reply |
| --- | --- |
| `extend({ job })` | `{ tag: "Built", value: { job, bundle: "c0" } }` |
| `assemble({ parts })` | `{ tag: "Packed", value: { inputs: parts, artifact: "pkg7" } }` |

Return the actual nonempty reference for each output. Workers must
keep bundles immutable and accessible, and make duplicate requests
safe even when concurrent. Use the entire job or package input as the
cache key. The coordinator checks the echoed inputs but trusts the
worker about content. Packaging creates an artifact in storage. It
doesn't publish a release.

For a controlled test call `await client.runner.pump("b1")` once per
sweep and read `buildViews.v1(client.get("b1").state)`. Use
`client.start()` for background scheduling and `await client.close()`
on shutdown.

1. Return bundles `a0` and `c0` for the initial assets and code jobs,
   in either order. Both have `plan: "rev7"`, `index: 0` and `base: ""`.
   Expect only the code job with `track: "code"`, index 1 and base `c0`
   on the next sweep.
2. Return `{ tag: "Busy" }` for that job. Expect the identical job again,
   then answer with `c1`. Expect `Packaging` and exactly
   `{ plan: "rev7", code: "c1", assets: "a0" }` for assembly.
3. Answer with the package above. Expect `Complete` with artifact `pkg7`.
   Changing either echoed input should give `Failed` with an empty artifact.
4. On a fresh run, call `client.cancel(id)` after the first sweep.
   Expect `Cancelled` with both first bundles and counts retained in
   `progress`. Cancellation also works in `Packaging`. Late work may
   finish remotely. It cannot change the terminal report.

`Busy`, timeout (60 seconds per stage, 90 per package) and uncertain
crash share one immediate retry **per job**. A second such outcome,
a `Broken` reply or a mismatched echo ends the build with a reason
and the last accepted progress. Exhaustion means the coordinator gave
up waiting. The worker may have succeeded.

## Scope of the checks

The [policy](intent.policy) asks for a handled build reply on both tracks
before assembly, at most two assembly requests, a package reply before
success and a terminal cancelled result after handling cancellation.
It also asks whether success is reachable. Reply history cannot express
that every index finished in order, that each retry used the same base,
or that assembly received precisely the latest bundles. Check those
against the worker requests and report.

The [quickstart](../../../QUICKSTART.md) documents named lanes and
record updates. I found no example of accumulating a variable number
of dependencies by key. This design varies the number of jobs at launch
and keeps two fixed chains. It stores the latest bundle on each chain
and leaves recipe lookup and intermediate storage to the farm.

Run the [independent scenarios](../README.md#reproduce) from the repository root.
