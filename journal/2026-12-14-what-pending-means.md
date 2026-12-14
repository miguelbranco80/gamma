# What pending means

14 December 2026

Putting [both halves of the application](../03-designs/composition-and-embedding.md) on one page forced us to choose what the old caller hears when the bank has paid but storage has only confirmed someone else's entry.

I would keep the old pending answer until the ledger catches up. That is safe only if the client already understands pending to mean that the service owns the request. A client that treats it as permission to create a fresh payment needs a different migration. A new client can see the bank receipt earlier. Neither should have to know where the task suspended.

The more interesting consequence is at admission. Suppose an existing application already has a submitted flag. Committing it just before calling Gamma leaves a crash window in which no one will pay. Committing it afterward leaves a window in which the old service may claim it never submitted a payment that has already gone out.

That changes the embedding question. Importing a pure function should be cheap. Starting a task requires a decision about who owns recovery even if the host uses only one line of Gamma. I want to test the smallest version of that decision before spending time on new syntax.
