# First run without a package install

A [clean source checkout](../README.md#try-it-in-a-new-directory) gave a surprising contrast. The original quickstart put Lean and the full verification suite first. But the Rust compiler has no registry dependencies. It built in under four seconds on this machine. A caller using the local runtime needs only Node and its SQLite module.

[The new command](../scripts/hello.mjs) builds the compiler and creates a parcel desk. In a sibling directory whose name included a space, creation, compilation and a first run took about four seconds with a warm system toolchain and no `node_modules`. This excludes installing Node, Rust and Git. The provider records a label before returning a timeout. The demonstration closes both databases, opens them again and looks up the existing label.

I changed the Gamma program to accept an unknown parcel and, separately, changed the adapter to report a different label. While checking these controls the first clean `npm test` reported exit zero even when it should have failed. Invoking the Node test runner inside another Node test inherited a flag that skipped every inner test.

[CI](../scripts/starter.test.mjs) now clears that flag, requires two passing project tests and insists that both edits fail. It also runs a separate model policy. TLC reached the print request and explored 18 states in the unchanged case. The permissive edit still type-checked and violated the independent policy after a single reply.
