# Sending on the way out

16 December 2026

One trace in automatic inspection showed a request pending forever in a terminal state. I initially read that as a model artifact. An independent run exposed three different outcomes.

With a handler that queued `API.write` and immediately entered `Done`, the SQLite store recorded a pending row. A managed scan skipped the instance because it had finished. Calling the low-level runner directly after reopening delivered the write once and ignored the reply. The TLA+ model allowed only stuttering at `Done`. It never considered that delivery. With a one-way notification, interruption after the transition could instead lose the notification altogether.

The [checker](../compiler/src/checker.rs) now rejects issuing a request on any path committing to a terminal state. It reports the command and the destination. A required operation needs somewhere to receive the answer. A disposable log line can use `emit`. A reply to an existing local caller can still finish a worker. No new syntax was necessary.

The [controls](../compiler/src/ownership_tests.rs) include initialization, a write in a handler, nested conditions, and a valid branch that finishes without issuing a command. Existing terminal instances with old outstanding work still deserve explicit recovery. A compile-time error cannot repair their history.
