# The runner also replies

A read-only request had a cutoff one second after creation. The adapter
declared success and timeout. With handlers for both, the compiler accepted
it and TLC passed eventual completion in four states. At 1,100 ms after
creation the runner correctly skipped the adapter. Delivering
`API.fetch::Expired` failed. The machine stayed in Waiting with a dispatched
row. The runner and the program disagreed about the alphabet.

The [checker](../compiler/src/checker.rs) now pairs the cutoff and reply in
the remote declaration. A local answer or timer named Expired is separate.
The managed client can also generate a timeout, and the runner recovering
a write can generate an uncertain crash. The application cannot require a
result payload from those deliveries. The same review found nonnumeric
metadata and constant timeouts outside the runner’s range reaching code
generation. Computed timeouts still need the runtime check.

The [regression](../04-bench/deadlines.test.mjs) destroys and reopens the
store before pumping. Starting at 97 ms, an adapter sees one call at 1,096
and none at 1,097 or 1,098. The latter two executions consume the request
through the expiry handler. This says when the runner decides, leaving
transport delays and external acceptance outside the claim.
