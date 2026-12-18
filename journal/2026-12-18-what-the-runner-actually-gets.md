# What the runner actually gets

18 December 2026

After checking the arguments and the handler that owns a notification, we changed one more line in the printer. The handler built the correct notification and returned an empty list. The job finished in `Done`. The callback saw nothing. An earlier fault in the scope of a repeated `let` kept the payer's ID in place of the recipient's. Both faulty builds had passed the ordinary review.

It matters where a conditional occurs. Pure helpers render top-level choices with statements. A borrowing `if let` can run several actions without committing a transition. I reused the same [body comparison](../compiler/src/codegen_ts/readback/control.rs) in both places. A test with an empty arm immediately followed by another choice on the same line made sure we did not demand two nonempty bodies. The return check now reads the whole result, including entry, cancellations, transfers and timer details.

I would stop the structural reader here for now. It has caught several distinct injected errors, but each extension ties another small part of the checker to the printer. Repeating every bit of the compiler in the reader would only move the question. Keep checking independently observed outcomes in SQLite and at the adapter.
