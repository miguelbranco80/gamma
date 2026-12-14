# Two copies of one address

I tried to write the simplest possible identity check, `a == b`. Each address had a string key and an integer serial. At `47ab706` a [compiled helper](../04-bench/verify-cli.test.mjs) gave me three negative answers. It rejected an address paired with itself, an independently copied address and a different destination.

The boundary decoder had done its job. It detached each incoming value. The generated comparison used JavaScript reference identity. Even a successful comparison inside one decision could therefore become false after serialization. That is a bad foundation for writing a receipt check.

The executable comparison now descends into validated records and variants. Field order does not matter. Sequence position does. Positive and negative zero compare equal, including inside a record. The test goes through the installed compiler and exercises both equality and inequality, including an optional payload.

This lets us ask for equality of a complete declared value. The author still has to choose what belongs in that value. A file's content hash is a useful identity for its bytes. It cannot distinguish two different publications of those bytes.
