# The same pending work can hide a different past

16 December 2026

What happens if both delivery orders finish with the same command but one creates an extra one along the way? We generated 24 small programs. Each has two reads with two possible answers apiece. The [independent run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-request-matrix.mjs) drives all eight histories per program through SQLite and examines the actual attempts, including cancelled ones.

In 20 programs the pending fields differ for at least one choice of answers. In four the fields agree for every choice. Gamma’s source check and all the computed extrema matched the finite experiment. But two of the four cases with agreement have a more interesting history. A handler stays and issues another command. When the second read arrives it can retire that command before the worker ever claims it. The next request can have a different attempt number.

We narrowed the [wording of the result](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#do-both-orders-queue-the-same-work) and kept a separate history for each example. The theorem compares fields of requests pending after two deliveries. A worker running between them is another schedule. A proof about the pending fields cannot tell a reviewer what that worker has already done.
