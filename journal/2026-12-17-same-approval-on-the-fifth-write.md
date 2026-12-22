# Is the fifth write still covered by the approval?

17 December 2026

The direct check had an important blind spot. Put the approved amount
in the token, compare it with the order and keep the first payment
unchanged. Alter only the fifth write. The original implication for
`Approve` still holds. The fifth request can carry a different amount
with exactly the same token and key.

The [new proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/token-write-queries.mjs) asks two
questions. Can any two writes in one run differ? Across independent
runs can matching records accompany different amounts, even if one
request comes from a later site? It keeps an earlier payload across
every intervening decision, including loops, and compares simultaneous
sends in order. Successful decisions on a fresh instance are the scope.
The store and the bank still have their own responsibilities.

The [payout and packing controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/token-writes.test.mjs)
include changes on writes two, three and five. A solver suggestion of
8765 reproduced a change to 8766 in SQLite. A guard preventing that
history kept the outcome open. The scanner controls exercised ten
versions with and without retries, 640 independent histories each.

Among 53 example programs five supplied comparisons across starts and
one supplied repeated writes. The original payout always keeps the
payload in one run. Different runs can use the same token with different
amounts. Checking the amount at entry still permits that. In the
[version carrying it](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-that-hold-on-the-fifth-payment-too),
matching `token.approved` suffices on every write. No new Gamma syntax
or user proof was involved.
