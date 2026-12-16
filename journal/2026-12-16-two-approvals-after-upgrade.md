# The earlier approval lost the race

16 December 2026

The old program buffers `Approve("first")`. The replacement has the same event and an explicit handler in the mapped state. That appeared sufficient in a structural release comparison. It is not.

Migration maps a saved snapshot without entering its state. The replay loop never starts. Redelivery of the first event returns a duplicate because its acceptance was durable. A new `Approve("late")` enters the direct handler immediately and wins. The first decision remains in the queue at completion. Testing a fresh start or comparing only event shapes misses this.

The [release check](../compiler/src/compat.rs) now requires continued deferral at the mapped state. At runtime [SQLite](../runtime/tests/terminal-deferred.test.ts) checks actual live rows during explicit upgrade and during migration on dispatch. With the new check, an unsafe destination refuses the migration and preserves the previous state. Keeping deferral lets a normal state change replay the original event first. Terminal history remains inert.

This is conservative. An operator with an empty queue may be able to upgrade a particular database when `gamma compat` refuses a general rollout. The service opens with a store check. A low-level client replacing code without changing the schema number should call `store.upgrade` explicitly.
