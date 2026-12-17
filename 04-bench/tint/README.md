# Blind maintenance at the tint bench

One batch of paint must match under two lights before staff can release it. Read [the owner brief](BRIEF.md) and [the service](tint.gamma). This directory holds the answer key. A blind reader gets only the brief, the baseline and twenty anonymous alternatives.

## Reproduce

Use Node 24 and a Gamma checkout with the ordinary compiler built. Set `experiment` to this directory and `gamma` to the checkout, both relative to your working directory. For example, from this directory if the checkout is two levels above it, run

```sh
experiment=.
gamma=../..
(cd "$experiment" && shasum -a 256 -c design.sha256 && shasum -a 256 -c plan.sha256)
node "$experiment/run.mjs" "$gamma"
```

To also write the neutral packet, full observations and compact ledger, pass a new destination directory as the last argument.

```sh
node "$experiment/run.mjs" "$gamma" tint-output
```

The runner creates a temporary directory for TypeScript bindings and SQLite files, then removes it. It runs serially, needs no network, and uses no Gamma analysis commands.

## Registered protocol

The brief was fixed before writing the program. The [design](design.sha256) fixes the brief, baseline and [single-span edits](edits.json). Each edit has a random 12-hex ID and predicts either the same owner-visible outcomes or a difference on a named example. The [plan](plan.sha256) fixes the executable protocol before running the alternatives. Each ID represents just one edit against the same baseline. Do not revise a prediction on a mismatch.

The [examples](cases.mjs) state the expected board, meter contacts and input disposition independently of the service. Meter answers use fixed fixtures rather than echoing the request. A board is a triple of stage, chip and worst difference. A missing field is null. The meter log records batch, chip and timeout in milliseconds. A disposition distinguishes a duplicate event or validation rejection from normal handling. Diagnostic prose, private state, versions and internal scheduling metadata are outside the owner comparison.

[Each run](bench.mjs) uses the generated client against a fresh on-disk SQLite database per scenario. Reads after each action use only the public view. A restart closes and reopens the same file. The tests control the pump, advance a mock timer across the real managed timeout and deliver answers after timeout or discard. They check malformed input, malformed replies and recovery. Two extra runs on the baseline deliberately swap outgoing codes and erase a zero in the host display. These controls stay outside the blind packet.

An alternative is different if a single expected observation differs. Each case stops at the first difference. Other cases still run. A matching finite suite supplies evidence within these scripts only. It cannot prove equivalence, establish that a physical meter tells the truth, or cover arbitrary crash timing.

The compact [readings](readings.jsonl) use one row per program or host control. Each row records source and observation SHA-256 digests, the observed result and the first divergent step per affected scenario. Each stop contains a one-based action number and the actual observation. All preceding observations equal the corresponding `want` entries in the examples. Without a stop the entire scenario matched. Host controls run only their named scenario. The trace hash covers the UTF-8 JSON object of observed arrays in scenario order using JavaScript `JSON.stringify` without a newline. The runner checks every prediction, its chosen witness and the complete frozen ledger.
