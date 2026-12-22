# The order finished but the read failed

16 December 2026

Six thousand sampled decisions completed in the billing example. The earlier verifier reported an unresolved calculation in the public view. It had looked for expressions that fail a decision. A failed read of an already committed result is a different event.

I checked every quantity from zero through one thousand by [submitting actual tickets](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-replay.test.mjs). The program uses `100 / (amount * 3 - 1233)` to display the result. At 411, the worker finished and the service had no further work. Reading the original ticket and resuming it both raised division by zero. Changing the last number to 1,234 left all 1,001 results readable in the independent run.

The [new search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-replay.mjs) connects the saved value read by the view to a path that could write it. Gamma proposed 411 and an ordinary Known reply. SQLite committed the result. The view failed outside the transaction. A fresh comparison of two equal copies now fails too.

Three controls refused that input, changed it before storing it or failed during the decision. None supplied a committed read failure. Another program kept a timer active and its first public interface readable while its second raised a refinement error. This check matters as soon as a client can see the value, even before completion.
