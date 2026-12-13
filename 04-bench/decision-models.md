# Payout and Writer as checked by TLC

These are the full modules from [the settlement loop](../03-designs/decision-core.md#a-settlement-loop-that-ran) and [the Writer classifier](../03-designs/decision-core.md#what-classify-means), each linked with its bounded machine library. [Reproduce the run](decision-core.md#reproduce) to inspect every JSON rule. The harness also checks that this page matches its outputs.

**How to read the modules.** Everything through `Spec` comes from the compiler. Starting at `Safe` the checks are hand-written. `Correct` checks each change. `Admits` asks whether required inputs have successors through `Next`. `Live` asks whether work eventually finishes under the fairness in `Spec`. The synthetic input and output fields record the most recent decision. Both modules use this TLC configuration.

```text
SPECIFICATION Spec
CHECK_DEADLOCK FALSE
INVARIANT Safe
PROPERTY Correct
PROPERTY Live
INVARIANT Admits
```

## Payout

Follow `Lost(g)` to `Unknown(g)` and `Unknown2(g)`. The compiler added the generation check in all three places. On an inconclusive lookup the first branch sleeps and the second hands off to review. The time and cap bounds in the policy are independent literals. The [experiment](decision-core.md#what-broke) changed the application while keeping those checks fixed.

### One payout rule in the core

This is the complete JSON rule for a lost reply, reformatted. Expressions start with their operation and type. A null index selects a scalar write. Guards, writes and outputs use the same old record with any local bindings.

```json
{
  "event": "Lost",
  "args": ["g"],
  "guards": [
    ["Eq","Bool",["ref","Text","payment"],["lit","Text","Sent"]],
    ["Eq","Bool",["ref","Nat","g"],["ref","Nat","attempts"]]
  ],
  "lets": {},
  "writes": {"payment":[null,["lit","Text","Looking"]]},
  "outputs": [["Lookup",[["ref","Nat","key"],["ref","Nat","attempts"]]]]
}
```

### Payout module

```tla
---- MODULE Payout ----
EXTENDS Naturals, Sequences
VARIABLES payment, now, attempts, wake, calls, input, out
vars == <<payment, now, attempts, wake, calls, input, out>>
key == 41
amount == 100
limit == 5
cutoff == 7
Init ==
    /\ payment = "Ready"
    /\ now = 0
    /\ attempts = 0
    /\ wake = 0
    /\ calls = 0
    /\ input = <<"Init">>
    /\ out = <<>>

Tick ==
    /\ (now < cutoff)
    /\ now' = (now + 1)
    /\ input' = <<"Tick">>
    /\ out' = <<>>
    /\ UNCHANGED <<payment, attempts, wake, calls>>

Reserve ==
    /\ (payment = "Ready")
    /\ ((attempts < limit) /\ (now < cutoff))
    /\ payment' = "Queued"
    /\ attempts' = (attempts + 1)
    /\ input' = <<"Reserve">>
    /\ out' = <<>>
    /\ UNCHANGED <<now, wake, calls>>

Issue ==
    /\ (payment = "Queued")
    /\ (now < cutoff)
    /\ payment' = "Sent"
    /\ calls' = (calls + 1)
    /\ input' = <<"Issue">>
    /\ out' = <<<<"Pay", key, amount, attempts, now>>>>
    /\ UNCHANGED <<now, attempts, wake>>

Ack(g) ==
    /\ (payment = "Sent")
    /\ (g = attempts)
    /\ payment' = "Closed"
    /\ input' = <<"Ack", g>>
    /\ out' = <<<<"Paid", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Found(g) ==
    /\ (payment = "Looking")
    /\ (g = attempts)
    /\ payment' = "Closed"
    /\ input' = <<"Found", g>>
    /\ out' = <<<<"Paid", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Lost(g) ==
    /\ (payment = "Sent")
    /\ (g = attempts)
    /\ payment' = "Looking"
    /\ input' = <<"Lost", g>>
    /\ out' = <<<<"Lookup", key, attempts>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Unknown(g) ==
    /\ (payment = "Looking")
    /\ (g = attempts)
    /\ ~((attempts >= limit) \/ ((now + 1) >= cutoff))
    /\ payment' = "Sleeping"
    /\ wake' = (now + 1)
    /\ input' = <<"Unknown", g>>
    /\ out' = <<>>
    /\ UNCHANGED <<now, attempts, calls>>

Unknown2(g) ==
    /\ (payment = "Looking")
    /\ (g = attempts)
    /\ ((attempts >= limit) \/ ((now + 1) >= cutoff))
    /\ payment' = "Closed"
    /\ input' = <<"Unknown", g>>
    /\ out' = <<<<"Review", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Wake ==
    /\ (payment = "Sleeping")
    /\ ((now >= wake) /\ (now < cutoff))
    /\ payment' = "Ready"
    /\ input' = <<"Wake">>
    /\ out' = <<>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Expire ==
    /\ (payment = "Sleeping")
    /\ (now >= cutoff)
    /\ payment' = "Closed"
    /\ input' = <<"Expire">>
    /\ out' = <<<<"Review", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Expire2 ==
    /\ (payment = "Ready")
    /\ (now >= cutoff)
    /\ payment' = "Closed"
    /\ input' = <<"Expire">>
    /\ out' = <<<<"Review", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Expire3 ==
    /\ (payment = "Queued")
    /\ (now >= cutoff)
    /\ payment' = "Closed"
    /\ input' = <<"Expire">>
    /\ out' = <<<<"Review", key>>>>
    /\ UNCHANGED <<now, attempts, wake, calls>>

Next ==
    \/ Tick
    \/ Reserve
    \/ Issue
    \/ \E g \in {1, 2, 3, 4, 5, 6} : Ack(g)
    \/ \E g \in {1, 2, 3, 4, 5, 6} : Found(g)
    \/ \E g \in {1, 2, 3, 4, 5, 6} : Lost(g)
    \/ \E g \in {1, 2, 3, 4, 5, 6} : Unknown(g)
    \/ \E g \in {1, 2, 3, 4, 5, 6} : Unknown2(g)
    \/ Wake
    \/ Expire
    \/ Expire2
    \/ Expire3
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Safe == /\ calls <= attempts /\ attempts <= 5
        /\ (payment = "Sent" => calls = attempts)
        /\ (payment = "Sleeping" => wake < 7 /\ attempts < 5)
StepOK ==
    /\ (input'[1] = "Issue" =>
           /\ now < 7 /\ out' = <<<<"Pay", 41, 100, attempts, now>>>>
           /\ calls' = calls + 1)
    /\ (input'[1] = "Reserve" => attempts' = attempts + 1)
    /\ (input'[1] = "Wake" => now >= wake /\ now < 7)
    /\ (input'[1] = "Lost" => out' = <<<<"Lookup", 41, attempts>>>>)
    /\ (input'[1] \in {"Ack", "Lost", "Found", "Unknown"} => input'[2] = attempts)
    /\ (input'[1] \in {"Ack", "Found"} => out' = <<<<"Paid", 41>>>>)
    /\ (input'[1] = "Unknown" =>
           IF now < 6 /\ attempts < 5 THEN payment' = "Sleeping" /\ wake' = now + 1
           ELSE out' = <<<<"Review", 41>>>> /\ payment' = "Closed")
    /\ (input'[1] = "Expire" => now >= 7 /\ out' = <<<<"Review", 41>>>>)
Correct == [][StepOK]_vars
Live == <>(payment = "Closed")
Can(e) == ENABLED (Next /\ input' = e)
Admits ==
    /\ (payment = "Sent" => Can(<<"Ack", attempts>>) /\ Can(<<"Lost", attempts>>))
    /\ (payment = "Queued" /\ now < 7 => Can(<<"Issue">>))
    /\ (payment = "Ready" /\ now < 7 => Can(<<"Reserve">>))
    /\ (payment = "Sleeping" /\ wake <= now /\ now < 7 => Can(<<"Wake">>))
    /\ (payment = "Looking" => Can(<<"Found", attempts>>) /\ Can(<<"Unknown", attempts>>))
    /\ (now < 7 => Can(<<"Tick">>))
    /\ (payment \in {"Sleeping", "Ready", "Queued"} /\ now = 7 => Can(<<"Expire">>))
====
```

## Writer

Start at `Receipt`. Compare the old generation with the incoming one and advance only this job's confirmed prefix. In `Closed` the five local values are the compiled classifier. `Rows` belongs to the independent observer. Changing the classifier does not rewrite that table.

### One Writer rule in the core

This is the complete JSON rule for a cumulative receipt. The `b` index means the other slot keeps its evidence. The [fault injection](decision-core.md#what-happened-outside-the-model) also demonstrates why `b` must come from a trusted association with the original command.

```json
{
  "event": "Receipt",
  "args": ["b","g","n"],
  "guards": [
    ["Or","Bool",["Eq","Bool",["get","Text",["ref",["vector","Text"],"job"],["ref","Nat","b"]],["lit","Text","Writing"]],["Eq","Bool",["get","Text",["ref",["vector","Text"],"job"],["ref","Nat","b"]],["lit","Text","Draining"]]],
    ["Eq","Bool",["ref","Nat","g"],["get","Nat",["ref",["vector","Nat"],"generation"],["ref","Nat","b"]]],
    ["Gt","Bool",["ref","Nat","n"],["get","Nat",["ref",["vector","Nat"],"prefix"],["ref","Nat","b"]]]
  ],
  "lets": {},
  "writes": {"prefix":["b",["ref","Nat","n"]]},
  "outputs": []
}
```

### Writer module

```tla
---- MODULE Writer ----
EXTENDS Naturals, Sequences
VARIABLES job, generation, prefix, input, out
vars == <<job, generation, prefix, input, out>>
owners == <<11, 22>>
Init ==
    /\ job = <<"Idle", "Idle">>
    /\ generation = <<1, 1>>
    /\ prefix = <<0, 0>>
    /\ input = <<"Init">>
    /\ out = <<>>

Admit(b) ==
    /\ (job[b] = "Idle")
    /\ job' = [job EXCEPT ![b] = "Writing"]
    /\ input' = <<"Admit", b>>
    /\ out' = <<<<"Write", b, generation[b]>>>>
    /\ UNCHANGED <<generation, prefix>>

Receipt(b, g, n) ==
    /\ ((job[b] = "Writing") \/ (job[b] = "Draining"))
    /\ (g = generation[b])
    /\ (n > prefix[b])
    /\ prefix' = [prefix EXCEPT ![b] = n]
    /\ input' = <<"Receipt", b, g, n>>
    /\ out' = <<>>
    /\ UNCHANGED <<job, generation>>

Cancel(b) ==
    /\ (job[b] = "Writing")
    /\ job' = [job EXCEPT ![b] = "Draining"]
    /\ input' = <<"Cancel", b>>
    /\ out' = <<<<"Stop", b, generation[b]>>>>
    /\ UNCHANGED <<generation, prefix>>

Recover(b) ==
    /\ ((job[b] = "Writing") \/ (job[b] = "Draining"))
    /\ (generation[b] = 1)
    /\ generation' = [generation EXCEPT ![b] = (generation[b] + 1)]
    /\ input' = <<"Recover", b>>
    /\ out' = <<<<"Watch", b, (generation[b] + 1)>>>>
    /\ UNCHANGED <<job, prefix>>

Closed(b, g, n, rejected) ==
    LET held == "Published" IN
    LET readResult == "Read" IN
    LET first == (IF (n >= 1) THEN (IF rejected THEN "StoredError" ELSE "Stored") ELSE "Refused") IN
    LET middle == (IF rejected THEN "Blocked" ELSE (IF (n >= 1) THEN "Published" ELSE "Blocked")) IN
    LET second == (IF rejected THEN (IF (n = 2) THEN "StoredError" ELSE "Blocked") ELSE (IF (n >= 1) THEN (IF (n = 2) THEN "Stored" ELSE "Refused") ELSE "Blocked")) IN
    /\ ((job[b] = "Writing") \/ (job[b] = "Draining"))
    /\ (g = generation[b])
    /\ (n >= prefix[b])
    /\ job' = [job EXCEPT ![b] = "Closed"]
    /\ prefix' = [prefix EXCEPT ![b] = n]
    /\ input' = <<"Closed", b, g, n, rejected>>
    /\ out' = <<<<"Answers", owners[b], held, readResult, first, middle, second>>>>
    /\ UNCHANGED <<generation>>

Next ==
    \/ \E b \in {1, 2} : Admit(b)
    \/ \E b \in {1, 2}, g \in {1, 2, 3, 4, 5, 6}, n \in {0, 1, 2} : Receipt(b, g, n)
    \/ \E b \in {1, 2} : Cancel(b)
    \/ \E b \in {1, 2} : Recover(b)
    \/ \E b \in {1, 2}, g \in {1, 2, 3, 4, 5, 6}, n \in {0, 1, 2}, rejected \in {FALSE, TRUE} : Closed(b, g, n, rejected)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Safe == \A b \in 1..2 : prefix[b] \in 0..2 /\ generation[b] \in 1..2
Rows == << <<"Refused", "Blocked", "Blocked">>,
           <<"Stored", "Published", "Refused">>,
           <<"Stored", "Published", "Stored">>,
           <<"Refused", "Blocked", "Blocked">>,
           <<"StoredError", "Blocked", "Blocked">>,
           <<"StoredError", "Blocked", "StoredError">> >>
StepOK ==
    LET e == input'[1] b == input'[2] other == IF b = 1 THEN 2 ELSE 1 IN
    /\ job'[other] = job[other] /\ prefix'[other] = prefix[other]
    /\ generation'[other] = generation[other]
    /\ (e = "Admit" => out' = <<<<"Write", b, 1>>>>)
    /\ (e = "Cancel" => job'[b] = "Draining" /\ out' = <<<<"Stop", b, generation[b]>>>>)
    /\ (e = "Recover" => generation'[b] = 2 /\ out' = <<<<"Watch", b, 2>>>>)
    /\ (e \in {"Receipt","Closed"} =>
           input'[3] = generation[b] /\ prefix'[b] = input'[4] /\ prefix'[b] >= prefix[b])
    /\ (e = "Closed" =>
           LET i == input'[4] + (IF input'[5] THEN 4 ELSE 1) IN
           /\ job'[b] = "Closed"
           /\ out' = <<(<<"Answers", IF b = 1 THEN 11 ELSE 22, "Published", "Read">> \o Rows[i])>>)
Correct == [][StepOK]_vars
Live == <>(job = <<"Closed", "Closed">>)
Can(e) == ENABLED (Next /\ input' = e)
Admits == \A b \in 1..2 :
    /\ (job[b] = "Idle" => Can(<<"Admit", b>>))
    /\ (job[b] = "Writing" => Can(<<"Cancel", b>>))
    /\ ((job[b] \in {"Writing", "Draining"}) =>
        /\ (generation[b] = 1 => Can(<<"Recover", b>>))
        /\ (\A k \in (prefix[b]+1)..2 : Can(<<"Receipt", b, generation[b], k>>))
        /\ (\A k \in prefix[b]..2, r \in BOOLEAN : Can(<<"Closed", b, generation[b], k, r>>)))
====
```
