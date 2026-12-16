# Half a millisecond

16 December 2026

What does `now > 0 && now < 1` mean? A checker using integer milliseconds sees no way into the branch. A test clock returning half a millisecond made the program queue a real request inside it.

We already validated `Instant` values in records. The implicit clock was a plain TypeScript number and a comparison could use it without going through checked arithmetic. It took only a fresh instance, one event and a custom clock to disagree with the proof.

[Generated decisions](../compiler/src/codegen_ts.rs) now check the clock as an `Instant`. The [store](../runtime/src/sqlite-store.ts) checks each clock reading as well. This covers scheduling and older compiled programs using the store. Rounding a reading could move it across a boundary chosen by the application.

The [test](../04-bench/automatic/bindings.test.mjs) covers a fractional value, infinities, `NaN` and both ends of the integer range. A refused event consumes no submission ID and queues no command. The same event can still be accepted with a valid reading. These checks establish the domain of a reading. A clock that runs backwards, a worker that pauses or a recipient that decides on another clock still needs separate consideration.
