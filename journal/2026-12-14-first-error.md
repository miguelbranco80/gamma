# The first error in a new project

Three independent sessions had the new [parcel desk](../FIRST_15_MINUTES.md), the public guides and a prebuilt CLI. Each could run the desk. Each also ran into a Java exception when it tried to verify a program in the restricted environment. A user trying `gamma verify --help` got a complaint about a file named `--help`.

Our useful distinction between a failed property and an incomplete check was still there. The explanation for the incomplete check was sitting in the log under a generic exception. Keeping that log required knowing a flag that the command could not explain.

I reproduced the failure with the same pinned jar and desk. TLC's Java management listener could not open a local socket. Running where local sockets are allowed checked the original program and found the documented counterexample in the changed one. Changing the program would not fix the first failure.

[Command help](../compiler/src/usage.rs) now works without any project files. The verifier includes the socket error when present and explains how to keep the log. An infrastructure failure still leaves the result `UNVERIFIED`. The [starter tests](../scripts/starter.test.mjs) exercise both help spellings for each command. A Rust fixture keeps the short, unhelpful top line in front of the real cause.
