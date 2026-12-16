# Saving an answer can hide an unused value

16 December 2026

A reply can be handled, its payload bound, saved and copied, and still have no effect on a decision. In a printer example the code waits for a caption, stores it, waits for the ink to dry and sends the person's name to the printer. Removing the wait would be visible in the control graph. Changing the text leaves that graph alone.

The [source pass](../compiler/src/verify/forward/reply_data.rs) follows plain aliases and complete copies through the saved states. A use in a condition, effect, public view or another expression prevents the finding. [The controls](../04-bench/automatic/reply-data.test.mjs) change the caption in separate SQLite runs and inspect what the printer receives. A second example changes the direct and recovered receipts. Both reach a terminal state, but the declared view always returns “Badge issued”.

This can be quite deliberate. The payout stores a receipt behind a status-only view. A digest can matter to an enforcement rule even though a handler never reads it. The report names the relevant states and says what it excludes. It leaves the judgment to the person reading the program.
