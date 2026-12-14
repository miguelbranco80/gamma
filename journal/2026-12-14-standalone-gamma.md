# Standalone Gamma and the meaning of embedding

14 December 2026

Miguel reaffirmed the direction today. Write safe code in a standalone Gamma language. Make it easy to call that code from an existing program and equally natural to run Gamma as the application that calls external services. Treat CI diagnostics and integrations as part of the language experience.

The [previous study](2026-12-14-same-graph.md) showed that the host can change an answer without changing the decision graph. I interpreted that as a reason to try a TypeScript authoring library. The experiment never tested how to author Gamma in TypeScript. Its evidence concerns the integrity of a boundary that exists whichever process starts first.

The distinction matters for the work ahead. The host needs bindings, reliable delivery and checked evidence. Putting an alternative spelling of Gamma in the host would leave those problems in place and add a second way to read the program.

The [first compiler milestone](../03-designs/standalone-gamma.md#first-compiler-change) returns to the [earlier plan](2026-12-13-which-language-on-top.md). Take a real Gamma handler and make its executable behavior and TLA+ action come from the same checked decision. The refactor that lost the rejection destination gives us a concrete place to start.
