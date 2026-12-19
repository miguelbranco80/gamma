# Which program was checked?

19 December 2026

Two separate runs of the Payout checks produced identical solver inputs, ordinary histories, generated models and labelled graphs. So did two runs of the linked Writer. Each TLC log contained a different process ID, working directory and wall clock. Even their report digests differed. These differences should survive in the original logs. They tell us little about whether the verdict can be reproduced.

Digging through the pipeline also corrected a possible misconception about `program`. It already identifies the generated TypeScript with the portable runtime import. A probe and an ordinary executable have to match that identity. It says less about the source text or the runtime behind that import.

The [loader](../compiler/src/main.rs) now captures the texts actually parsed, in import order. The [profile](../compiler/bin/core/identity.mjs) records their digests, the exact input plan and the runtime modules. Before applying requirements, the verifier loads the inputs again. The [test](../04-bench/automatic/core-archive.test.mjs) checks ordinary build bytes and edits a comment two imports down. Reusing the old inputs fails even though the program bytes agree.

A content identity answers a question about equality. Trusting the file containing the identity is a separate decision. CI should reconstruct the inputs and actually recheck the conclusions.
