# A write hidden by a move

16 December 2026

A job starts in the left slot. `Shift` moves it into the right slot. `Submit` sends a command if the left slot is empty. The [SQLite run](../04-bench/automatic/handle-movement.test.mjs) sent the command. TLC passed a claim that the command could never be sent.

The old rule had a good reason. Clearing every slot absent from a destination would hide a dropped obligation. Clearing only a closed one left the old bit set after a move. `gamma verify` rejected the disagreement during its independent check of saved fields. A reader of the raw export had no such protection.

We now follow the matched owner through aliases and repacking. An identified transfer into a live destination can clear the old location. A missing destination still leaves evidence of an unclosed job. A helper hiding the source can stop export. A second control moves through a required field and closes against the persisted request.

The [model](../compiler/src/codegen_tla/resources.rs) still tracks presence. It cannot distinguish two job identifiers. That comparison belongs to the command and the handler accepting the answer.
