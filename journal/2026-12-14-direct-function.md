# A pure call had a different input domain

The [calculation proof](2026-12-14-unsampled-fee.md) starts at one cent. The task service rejects a zero payment. A JavaScript application that imports just `payment` from the same generated file could pass a numeric payee, an object for currency and zero gross. I got a record containing exactly that data and a zero net. Calling `fee(-1)` also returned zero. No stored machine, typed adapter or service was involved.

That is an important embedding path. A team might first adopt Gamma for a small calculation and leave the surrounding application alone. They should not have to start a worker or set up SQLite to get the declared checks.

The [type table](../compiler/src/codegen_ts/protocol.rs) is now shared with generated pure functions. Inputs and outputs are checked inside the function, including nested records, helper calls and imported functions. An object argument is detached before checking it. A JavaScript getter cannot give one answer to the check and a second answer to the body.

The [standalone library test](../04-bench/verify-cli.test.mjs) calls compiled functions without opening a store. It exercises a malformed record, a changing getter and a helper returning a wrong refined value. The [payment test](../04-bench/exp4-payments/boundary.test.ts) also checks both ends of the proof domain. This has a cost for large records and repeated internal calls. A later optimization needs to preserve checks at every untrusted entry point and any remaining unproved refinement.
