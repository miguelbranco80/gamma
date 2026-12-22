# A matching key can close a replacement lease

16 December 2026

Two calls leave together. The first answer closes a lease. The handler builds a new one with exactly the same fields, then stays. The second answer closes **that** lease. Gamma counted both uses correctly. It even checked both keys. I wanted a reviewer to see what happened without first inventing a new key.

The [source check](../compiler/src/verify/forward/identity/continuity.rs) asks if the closed handle was already present in the state saved when this attempt was issued. The [SQLite replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ownership.test.mjs) observes a handle through validator copies inside a decision, then follows its location through serialization. It also tries numbered leases independently. With a fresh entry and a new call the old answer no longer settles the replacement.

I checked 22 stripped programs. The scheduler had four close sites, payout six and drain one. Every one carried a handle from the issuing state, with a matching execution. Another control gave a Voucher and a Lease the same fields. The report needed the resource type too.

This gives the reader one more fact about a working program. A replacement can be intentional. Another problem survives both the key check and this one. Two different handles could already have been present, and both could carry the same key.
