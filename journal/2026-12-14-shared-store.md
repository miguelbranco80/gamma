# Which worker wakes up?

14 December 2026

A single-machine database could ask for all active instance IDs. That shortcut lets a task worker claim a Writer command when both live in the same database. Checking a reply after dispatch would be too late. An adapter may already have contacted the recipient.

New instances now record the owning machine. The managed client selects its own IDs and the [runner](../runtime/src/runner.ts) checks ownership before claiming a command. Legacy rows have no owner, so a deployment must identify those rows before sharing an existing store.

Composition also creates a second kind of transaction. Confirming one ledger item advances Writer and wakes its original caller. Both decisions need to survive together. The [store](../runtime/src/sqlite-store.ts) now uses savepoints for nested calls and buffers detached trace observations until the outer commit.

The [tests](../runtime/tests/transaction.test.ts) injected an exception after two nested creations. No envelope, command or trace survived. Rolling back just one savepoint preserved its neighbors. Another observer changed the value it received and threw. The stored row and the caller still agreed on the original value. An observer with its own database credentials remains trusted.
