# What the witness used

18 December 2026

I reran the locked door example from a shell. The report ruled out the witness and then described the matching reply rule as having no source check requested. The optional send comparison was indeed absent. The witness proof depended on the reply check. A reader following the report could reasonably conclude that the rule had no bearing on the result.

The [checker](../compiler/src/verify/witness_source.rs) now receives the distinct rule names from the same induction that produced the state exclusions. It checks their membership in the module. These names cannot fill a hole in the state table. The [console](../compiler/src/verify/report.rs) identifies the runtime assumptions and names a separate Send check when relevant. Existing JSON fields keep their meanings.

We do not claim that every listed rule is essential for every conclusion. The list covers the whole induction. For a particular handler inspect the linked fields and request alternatives in the saved table. [Tests](../04-bench/automatic/witness-source.test.mjs) check the ordinary console, the structured answer and an unsupported predicate. That last predicate earns no place on the list.
