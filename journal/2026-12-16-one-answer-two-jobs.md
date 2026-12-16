# One answer could close two jobs

16 December 2026

I tried running two jobs of the same type and sending a drain request for the first. On the one successful reply, `close s.first` followed by `close s.second` reached a terminal state. The baseline compiler reported zero linear leaks. Both handles had each been consumed once. The checker had forgotten to count the evidence that allowed those two releases. It would even accept `close missing` in an authorized handler that preserved the real obligations.

The [checker](../compiler/src/checker.rs) now tracks whether that reply has already been used to release a handle. Two separate alternatives can each spend it. A later statement reachable after either must account for the earlier use. This catches the error without asking the author to write another line of Gamma. A single acknowledgement covering an explicit batch would require a different rule describing membership.

The [tests](../compiler/src/ownership_tests.rs) include aliases, sequential statements, nested choices and cases where it is correct to retain the work. The rule cannot establish that the one permitted close referred to the job the worker actually drained. Even two different strings need some connection from the service request to the identity of a handle. Keep that second question separate from counting releases.
