# Who got the notice?

18 December 2026

A notification named two fields out of declaration order. For the experiment I let the TypeScript printer keep each label and take the expression from the other argument. Both expressions were correct, including the type checks. The [Notice case](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-gets-the-notification) passed review at `4b73379c`. Both assignments in the model concerned the stored IDs. After reopening the store, the callback received the payer's ID as the recipient.

An ordinary bank request was less interesting. The same kind of change in a sampled outbox command was already visible. A different injected error put the timeout in the expiry field. Five pending requests expired on restart instead of being dispatched. That fault also failed sampling.

The [new check](../compiler/src/codegen_ts/readback/commands.rs) looks at the actual command in both builds. It needs the binding from before a new attempt shadows it, and the distinction between a field named `timeout` on a notification and a timeout on a durable request.

Across 250 programs, all 500 ordinary and instrumented outputs matched the previous compiler byte for byte. A different control switched the IDs in the source. The message arrived exactly as written. There is still a question about which branch should have sent it.
