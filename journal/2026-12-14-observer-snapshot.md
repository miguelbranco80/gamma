# When the test sees two different commits

[One CI run](https://github.com/miguelbranco80/gamma/actions/runs/49263880612) failed while the test prepared to kill the Gamma worker. The bank had two posts. A already had a local ledger route. Yet the test said both A and B were still waiting on a bank reply. The failure disappeared on later runs.

The [observer](../04-bench/exp4-payments/parity.test.ts) read the outbox and the routes in separate queries. The worker could commit A's reply between them. Rereading until the expected set appeared would have made an actual routing bug harder to catch.

I forced a commit at a precise point. After the observer read an empty envelope table, another connection submitted a payment. Without a read transaction, the next query returned an approval request for an instance the observer had never seen. With one transaction, both local reads stayed empty. A fresh observer saw both rows. The original crash assertions are unchanged.

We now take one snapshot per file. The local store and the recipient store can still reflect different instants. We also transferred recovery between a standalone process and a TypeScript host at six stops on the same database. After an upgrade, the old ticket finished with one approval, one post, one ledger write and one watch at every stop.
