# Freeze the finish line

Our [last design review](../03-designs/computation.md) produced useful distinctions and another experiment we could try. Miguel asked a more important question. What result would make us stop?

We agreed to [ten criteria](../03-designs/prototype-criteria.md) and a single evaluation of the candidate. They start from `abd20a5f`. I counted 610 model modules and 69 core modules. A shorter directory listing by itself earns nothing. The question is whether two parts of the verifier can still give different meanings to the same decision.

I counted the required claims in the [release selection](../scripts/core-checks.mjs) separately from the attempts to recheck them. There are 38. The old comparison also found differences on all 15 faulty edits. It proved two of six safe rewrites equivalent. The other four comparisons stayed open. Those distinctions matter when replacing anything.

The goal includes human use. A test run by an agent can tell us about missing documentation. It cannot establish how accurately or quickly a human reviews changes. Report missing measurements explicitly.
