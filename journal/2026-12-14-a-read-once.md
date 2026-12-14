# A read that happened once

When [Indexer](../04-bench/exp5-publish/indexer.gamma) sees `Moved` it asks the repository for the new head. I changed that one branch to retry immediately, proposing the original base and asking to publish. The worker still sends the exact queued edit. It still computes the correct answer relative to the value it supplies as its observation.

[The lifetime policy](../04-bench/rounds.test.mjs) requires a previous read whenever a proposal is outstanding. The changed worker passed, including a witness for a proposal after `Moved`. The liveness rule about leaving the apply state passed too. In that model an eventual timeout takes the worker to a lookup. A private Git store that keeps returning `Moved` is under no obligation to time out.

Both composed models found a violation of `Completes`. The scheduler can keep running, the repository can keep replying and no commit of that outdated proposal is enabled. Both finite prefixes replayed in SQLite.

I then let another publisher win immediately after the first read. The real worker read the branch a second time and returned Conflict. The changed worker remained pending through more than a dozen retries and a restart. Its reads array contained a single value. Nothing was lost in Git. The cost was a ticket that could never finish under those answers.

A person should be able to require a new observation after the event that invalidated the last one. That is a smaller claim than proving who supplied the observation or whether the branch has changed again.
