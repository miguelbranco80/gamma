# False is a complete answer

16 December 2026

The first answer selection worked for a record like `Ready(Decision)` with one Boolean field. A simpler declaration, `Ready(Bool)`, still lost the value. It looked tempting to invent a field named `value`. That field happens to be a perfectly legal part of a different public interface.

[The input selection](../compiler/src/codegen_tla/reply_inputs.rs) now keeps the two cases distinct. In the report `<payload>` refers to the whole answer. It adds no syntax. A policy trying to observe a nonexistent field still fails the ordinary field check.

We tried true and false on the [signal machine](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/direct-replies.test.mjs) before and after queuing a caller input. The real SQLite store and generated model agree. Inverting a value during storage still leaves the same set of destinations. The path comparison detects the difference. A scalar false that leads to a real stop has to reproduce the false answer on the actual claim.

The model in this case grew from 13 to 16 states. It can represent the two stored values separately and drops the open guard. Counting states alone would have ranked the less informative model ahead.
