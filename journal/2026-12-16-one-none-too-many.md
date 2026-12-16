# One None too many

16 December 2026

Do we trust the certificate? For the graph it read, yes. For this program, the previous result was wrong.

The [example](../04-bench/automatic/handle-movement.test.mjs) stores a linear job in an optional field. The job itself is an enum with two statuses, `None` and `Active`. For `Some(None)`, `Submit` should send one message. A real SQLite run did. With an active job it sent none.

We treated the extracted job as another name for its containing field. After matching `Some(job)`, testing `None` on the job amounted to requiring the field to be both full and empty. TLC accepted a claim that the message was never pending. The independent proof of the request bound agreed. Even the auditor for eligible input paths accepted it. All three had inherited the same mistake.

Separate [ownership from tests on the optional value](../compiler/src/codegen_tla/values.rs). An inner test without a representation in the model now keeps both possibilities. TLC finds the message and Lean checks a maximum of one. This is why the next comparison has to include actual execution paths.
