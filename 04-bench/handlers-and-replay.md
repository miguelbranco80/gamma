# What does writing the states by hand buy?

13 December 2026 · Local Python experiment · Simulated interruptions and fake recipients

**The same upgrade made both programs answer the wrong callers.** One suspended inside an ordinary generator. The other entered a named state and ran a handler on the next event. Each satisfied the same checks on outstanding work and replied to each caller exactly once.

Consider two writes for A and B on the left and two for C and D on the right. The storage service sees the data without the callers’ names. Restart after submitting both, before either receipt arrives. The new code reverses the assignment of callers when building the batches. Replay exactly reproduces the two storage calls. When the left service reports one success, C gets success and D gets failure. A and B should have received those answers. When the right service reports zero successes, A wrongly gets a failure.

**Require an account of who is waiting for what.** A stored assignment, a replayable input with the right version of its code, or a checked projection at each suspension can provide that information. The existence of a state called `join` establishes none of it.

## What we varied

Each Python generator uses `yield` and receives a result when resumed. Each handler takes the previous state and an event and returns the next state and the same kind of effects. Both use one router, JSON round trip, replay engine, commit check and adapter. The host discards a proposal before every commit and computes it again from the last committed record. It reconstructs every subsequent turn from history, suppressing past effects and comparing command order, arguments and completion. A control keeps the process warm. A third restores the explicit handler from its saved state, changing **only the recovery method**.

- A lookup retries once after expiry. Two inputs, immediate success or failure, or a retry with three outcomes and an optional late success or failure from the first attempt give 22 schedules. Upgrading after each nonterminal turn gives 40 schedule and upgrade combinations.
- A Writer model immediately acknowledges one in-memory edit and launches two independent batches. Two owner assignments, either arrival order, zero to two successes per batch and an optional duplicate of the first receipt give 72 schedules and 144 upgrade combinations. Each schedule also repeats its final reply.

A separate table specifies which calls and replies each turn must deliver, including the successful prefix and failed suffix for each named caller. It retains multiplicity and ignores order **within one turn** because these recipients are independent. It checks the adapter output and eventual completion. The host checks live key uniqueness, one response per caller and completion exactly when no jobs remain. It trusts the router to correlate responses.

## What caught the faults

Direct and explicit replay had **identical event, proposal and delivery traces and outcomes in 2,440 paired runs**. The total is eight lookup versions × 62 cases plus nine Writer versions × 216 cases. These reuse prefixes and include original programs, three valid edits and twelve deliberately faulty edits across the two workloads. Warm and restarted runs agreed on every fresh case.

One successful schedule per workload exposed five of the twelve faults. Across the fresh suite the host stopped three kinds of fault at a commit check, namely a repeated retry, a missing caller and premature completion. The independent observer exposed the other nine. For example, changing only the router to accept the expired attempt's reply as the retry's result produced an early reply in all 24 upgrade cases with a late response, including 12 where the retry was already pending. Changing only an adapter corrupted lookup arguments in 22/22 fresh runs and reversed stored data in 72/72 Writer runs. All passed the host checks.

| Writer change | Replay, either source style | Explicit handler restored from snapshot |
|---|---|---|
| Extract a helper | 144 correct | 144 correct |
| Reverse independent batch submissions | 144 blocked | 144 correct |
| Exchange the two groups of callers at startup | 72 wrong, 72 blocked | 144 correct |
| Count one extra success | 80 wrong, 48 blocked, 16 correct | 112 wrong, 32 correct |
| Rename the handler's saved phase | 144 correct for handler replay | 144 unreadable |

A blocked run detected a replay mismatch and left a caller waiting. “Correct” means the **observed run** fulfilled the contract. Some edits affect only completed steps. The snapshot preserved old owner assignments yet all 72 new starts with that edit failed. Reading either phase name fixed all 144 snapshot failures. Comparing each turn's unordered multiset instead of its ordered commands admitted all 144 safe reorderings. That comparison would be unsafe where order matters.

The owner mix-up passed replay before the first receipt. After one receipt, the existing replies identified the recipients and replay blocked. Including the owner map in replay comparison blocked **all 144** cases in both styles. Retrying an incompatible replay with the original code restored all 144 correctly. That fallback still missed 80 bad upgrades with the extra-success edit. Old history cannot certify what the new code will do on an unseen event.

## What can a reviewer recover?

Group each correct Writer interruption by what is visible plus the next live receipt key. Count a group as ambiguous if its histories require different recipients. Open keys alone left 4 of 4 groups ambiguous. Prior commands left 2 of 14 ambiguous. Original input plus full event and command history left 0 of 16. The outstanding owner map left 0 of 8, and a lookup in that map predicted the right callers at every interruption. Either source form exposed it. This measures the information available to a reviewer.

## How far that goes

[Adya et al.](https://www.usenix.org/legacy/publications/library/proceedings/usenix02/full_papers/adyahowell/adyahowell_html/index.html) separate scheduling from who manages the suspended stack. [Burckhardt et al., theorem 6.4](https://angelhof.github.io/files/papers/durable-functions-2021-oopsla.pdf#page=23) prove equivalence of history and intermediate states for their deterministic model. Replacing the program during recovery adds another obligation. Even the matching rule varies. [Temporal documents matching scheduled activities by type and ID](https://docs.temporal.io/workflow-definition#changing-activity-arguments-and-options), allowing changed arguments. Here omitting lookup arguments from matching removed 18 historical mismatches while leaving all 18 wrong future retries.

[Desai et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/pldi212_desai.pdf) report over 300 bugs found by exploring P's USB driver design, mostly unexpected unhandled events. That is a persuasive reason to check event coverage. [Deligiannis et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2023/04/978-3-031-30820-8_26.pdf) also explore schedules of ordinary C# task code. Neither isolates the effect of requiring authors to spell out every state.

A [controlled study of UML diagrams](https://link.springer.com/article/10.1007/s11219-018-9407-9) found a distinction between comprehending the diagram and deriving good test cases. The diagrams exposed different information about preconditions and expected results. That human study gives a reason to measure reviewer prediction separately from test quality. It cannot rank these two programs.

These bounded examples assume deterministic code and atomic commit. They omit lost acknowledgements after external delivery, real storage failure and scheduler fairness. They measure neither Gamma's checker nor repair time or defect rates. Requiring hand-written states would earn a place if a validator or reviewers could reliably catch a consequential missing event policy or migration that an equally instrumented direct program missed. Here the useful requirement was visible, versioned ownership at an interruption.

## Reproduce

Tested with Python 3.9.6 and the standard library. Save the Python block to a temporary file and run `python3 trial.py` without optimization. The script edits its own four example functions and two host functions in memory, so it needs a file on disk. From this Markdown file the following commands extract and run it. Set `report` to the path of this document.

```sh
d=$(mktemp -d)
awk '/^```python$/ {on=1;next} /^```$/ {on=0} on' "$report" > "$d/trial.py"
python3 "$d/trial.py"
```

<details>
<summary>Executable comparison and independent expectations</summary>

```python
"""Python 3.9+. Run python3 trial.py. Stop on unexpected results."""
from collections import Counter, defaultdict
from inspect import getsource
from itertools import product
import json

# One turn proposes [commands, finished, diagnostic ownership map].
# Only the first two fields normally participate in replay matching.
def lookup(n):
    _, status = yield [["ask", "one", n]], False, {}
    if status == "expired":
        _, status = yield [["ask", "two", n]], False, {}
    result = "unknown" if status == "expired" else status
    yield [["tell", "U", result]], True, {}

def lookup_step(n, state, event):
    if state is None:
        return "first", ([["ask", "one", n]], False, {})
    _, status = event
    if state == "first" and status == "expired":
        return "second", ([["ask", "two", n]], False, {})
    result = "unknown" if status == "expired" else status
    return None, ([["tell", "U", result]], True, {})

def writer(ids):
    owners = {"L": ids[:2], "R": ids[2:]}
    calls = [["write", "L", "xy"], ["write", "R", "zw"]]
    key, count = yield calls + [["tell", "M", "+"]], False, owners
    while owners:
        group = owners.pop(key)
        replies = [["tell", who, "+" if i < count else "-"] for i, who in enumerate(group)]
        key, count = yield replies, not owners, owners

def writer_step(ids, state, event):
    if state is None:
        owners = {"L": ids[:2], "R": ids[2:]}
        calls = [["write", "L", "xy"], ["write", "R", "zw"]]
        return ["join", owners], (calls + [["tell", "M", "+"]], False, owners)
    phase, owners = state
    if phase != "join":
        raise UnknownPhase()
    key, count = event
    group = owners.pop(key)
    replies = [["tell", who, "+" if i < count else "-"] for i, who in enumerate(group)]
    return ["join", owners] if owners else None, (replies, not owners, owners)

# Independent observations. Each schedule has (incoming, expected recipient calls)
# at start, after each live receipt, and at stale / duplicate deliveries.
def cases(job):
    if job == "lookup":
        for n in [40, 100]:
            start = (None, [["ask", "one", n]])
            for answer in ["yes", "no"]:
                end = (["one", answer], [["tell", "U", answer]])
                yield n, [start, end, (end[0], [])]
            retry = (["one", "expired"], [["ask", "two", n]])
            for late, reply in product([None, "yes", "no"], ["yes", "no", "expired"]):
                gap = [(["one", late], [])] if late else []
                out = {"yes": "yes", "no": "no", "expired": "unknown"}[reply]
                end = (["two", reply], [["tell", "U", out]])
                yield n, [start, retry] + gap + [end, (end[0], [])]
    else:
        start = (None, [["tell", "M", "+"], ["write", "R", "zw"], ["write", "L", "xy"]])
        for ids, order, a, b, dup in product(["ABCD", "CDAB"], ["LR", "RL"], range(3), range(3), [0, 1]):
            def receipt(k, size):
                x, y = {"ABCDL":"AB", "ABCDR":"CD", "CDABL":"CD", "CDABR":"AB"}[ids+k]
                u, v = ["--", "+-", "++"][size]
                return ([k, size], [["tell", x, u], ["tell", y, v]])
            first = receipt(order[0], a)
            last = receipt(order[1], b)
            yield ids, [start, first] + [(first[0], [])]*dup + [last, (last[0], [])]

class UnknownPhase(Exception):
    pass

def copy(x):
    return json.loads(json.dumps(x))

# The only host edits. Late reply is deliberately misrouted on the lookup.
def route(event, pending):
    if event is None or event[0] in pending:
        return event
    return False

def wire(batch):
    return copy(batch)

def edit(fn, old, new):
    src = getsource(fn)
    assert old in src, (old, src)
    scope = {"UnknownPhase": UnknownPhase, "dispatch": dispatch}
    exec(src.replace(old, new), scope)
    return scope[fn.__name__]

def dispatch(calls):
    return list(calls)

# Same driver and atomic JSON commit. On cold runs throw away one complete
# proposal before each commit, then restore and compute it again.
def run(job, direct, case, mode, version, cut, host, match, groups=None):
    arg, trace = case
    original = globals()[job + ("" if direct else "_step")]
    callers = set("U" if job == "lookup" else "MABCD")
    disk = [[], None, [], [], False] # history, snapshot, pending, answered, done
    cursor = None
    wrong = False
    path = []
    def signature(packet):
        commands, done, owners = packet
        if match == "canonical":
            return sorted(commands), done
        if match == "by-id":
            return [(tag, key) if tag == "ask" else (tag, key, value)
                    for tag, key, value in commands], done
        return packet if match in ("owners", "fallback") else (commands, done)
    for i, (event, expected) in enumerate(trace):
        log, snap, pending, answered, done = copy(disk)
        fn = original if i < cut else version
        send, receive = (wire, route) if i < cut else host
        msg = receive(event, pending)
        path.append([msg])
        if msg is False:
            wrong |= bool(expected)
            continue
        def propose(active=fn):
            cur = cursor if mode == "warm" else (snap if mode == "snapshot" else None)
            def tick(e):
                nonlocal cur
                if direct:
                    if cur is None:
                        cur = active(arg)
                    return copy(cur.send(e))
                cur, result = active(arg, cur, e)
                return copy(result)
            if mode == "replay":
                for prior, packet in log:
                    if signature(tick(prior)) != signature(packet):
                        if match == "fallback" and cut and active != original:
                            return propose(original)
                        return None, None
            return tick(msg), cur
        try:
            if mode != "warm":
                discarded, _ = propose()
                snap = copy(disk[1])
            proposal, cursor = propose()
        except UnknownPhase:
            return "schema", path
        if mode != "warm":
            assert discarded == proposal
        if proposal is None:
            return "replay", path
        path[-1].append(proposal)
        commands, done, owners = proposal
        if msg is not None:
            pending.remove(msg[0])
        for tag, key, data in commands:
            if tag == "tell":
                if key not in callers or key in answered:
                    return "guard", path
                answered.append(key)
            else:
                if key in pending:
                    return "guard", path
                pending.append(key)
        if done != (not pending) or (done and set(answered) != callers):
            return "guard", path
        log.append([msg, proposal])
        disk = copy([log, cursor if mode == "snapshot" else None, pending, answered, done])
        observed = send(disk[0][-1][1][0])
        path[-1].append(observed)
        wrong |= sorted(observed) != sorted(expected)
        if groups is not None and not done:
            # Which callers must hear from the next live reply?
            nxt, answers = next((e, a) for e, a in trace[i+1:] if a)
            targets = tuple(sorted(k for t, k, _ in answers if t == "tell"))
            def group(label, view):
                groups[label][json.dumps([view, nxt[0]])].add(targets)
            group("open", sorted(pending))
            group("commands", [x[1][0] for x in log])
            group("full", [arg, [[e, packet[:2]] for e, packet in log]])
            group("map", owners)
            if job == "writer":
                assert tuple(sorted(owners[nxt[0]])) == targets
    return ("oracle" if wrong or not disk[-1] else "ok"), path

# Same semantic edits, one location per program or adapter unless noted.
def variants(job, fn):
    yield "base", fn, wire, route
    if job == "lookup":
        for label, old, new in [
            ("neutral", '"two", n', '"two", n + 0'),
            ("wrong-value", '"two", n', '"two", n + 1'),
            ("double", '["ask", "two", n]', '["ask", "two", n], ["ask", "two", n]'),
            ("skip-retry", 'status == "expired":', 'status == "never":'),
            ("false-success", '"unknown"', '"yes"')]:
            yield label, edit(fn, old, new), wire, route
        yield "wire", fn, edit(wire, 'copy(batch)', '[[t,k,d+1 if t=="ask" else d] for t,k,d in batch]'), route
        yield "late", fn, wire, edit(route, 'return False', 'return ["two",event[1]] if "two" in pending else False')
    else:
        for label, old, new in [
            ("helper", 'calls +', 'dispatch(calls) +'),
            ("reorder", 'calls +', 'calls[::-1] +'),
            ("owner-swap", '{"L": ids[:2], "R": ids[2:]}', '{"L": ids[2:], "R": ids[:2]}'),
            ("off-by-one", 'i < count', 'i <= count'),
            ("reverse", 'enumerate(group)', 'enumerate(group[::-1])'),
            ("drop", 'enumerate(group)', 'enumerate(group[:1])'),
            ("early", 'not owners, owners', 'True, owners')]:
            yield label, edit(fn, old, new), wire, route
        yield "wire", fn, edit(wire, 'copy(batch)', '[[t,k,d[::-1]] for t,k,d in batch]'), route
        if fn == writer_step:
            yield "rename", edit(fn, '"join"', '"waiting"'), wire, route
            new = getsource(fn).replace('"join"', '"waiting"')
            scope = {"UnknownPhase": UnknownPhase}
            exec(new.replace('phase != "waiting"', 'phase not in ("join", "waiting")'), scope)
            yield "migrate", scope[fn.__name__], wire, route

def sweep(job, direct, mode, upgrade, match="strict", groups=None):
    fn = globals()[job + ("" if direct else "_step")]
    out = {}
    for label, changed, send, receive in variants(job, fn):
        results = []
        for arg, trace in cases(job):
            # Upgrade immediately AFTER each distinct nonterminal accepted turn.
            cuts = [i+1 for i, (_, expected) in enumerate(trace) if expected][:-1] if upgrade else [0]
            for cut in cuts:
                results.append(run(job, direct, (arg, trace), mode, changed, cut,
                                   (send, receive), match, groups if label == "base" else None))
        out[label] = results
    return out

def counts(results):
    return dict(Counter(label for label, path in results))

def summary(results):
    return " ".join(f"{label}={counts(xs)}" for label, xs in results.items())

for name in ["lookup", "writer"]:
    observations = [defaultdict(lambda: defaultdict(set)) for _ in range(2)]
    for upgrade in [False, True]:
        d, e = [sweep(name, style, "replay", upgrade, groups=g if not upgrade else None)
                for style, g in zip([True, False], observations)]
        s = sweep(name, False, "snapshot", upgrade)
        assert all(d[k] == e[k] for k in d)
        assert set(counts(d["base"] + s["base"])) == {"ok"}
        if not upgrade:
            assert sweep(name, True, "warm", False) == d
            assert sweep(name, False, "warm", False) == e == s
            assert observations[0] == observations[1]
        print(name, "upgrade" if upgrade else "fresh", sum(map(len,d.values())), "matched cases")
        print("matched replay", summary(d))
        if name == "writer":
            print("handler replay only", summary({k:e[k] for k in e if k not in d}))
            assert counts(e["rename"]) == counts(s["migrate"]) == counts(d["base"])
            if upgrade:
                assert counts(s["rename"]) == {"schema":144}
                assert counts(s["owner-swap"]) == {"ok":144}
                assert counts(d["owner-swap"]) == {"oracle":72,"replay":72}
        if not upgrade:
            smoke = 0 if name == "lookup" else 16  # 40, yes / ABCD, LR, both full
            print("one successful schedule flags", [k for k, xs in d.items() if xs[smoke][0] != "ok"])
            print("full suite flags", [k for k, xs in d.items() if set(counts(xs)) != {"ok"}])
        print("snapshot", summary(s))
    probes = [("by-id", "wrong-value", True)] if name == "lookup" else [
        ("canonical", "reorder", True), ("owners", "owner-swap", True),
        ("fallback", "owner-swap", True), ("fallback", "owner-swap", False),
        ("fallback", "off-by-one", True)]
    for comparison, label, upgrade in probes:
        a, b = [sweep(name, style, "replay", upgrade, comparison)[label] for style in [True, False]]
        assert a == b
        print("matched", comparison, label, "upgrade" if upgrade else "fresh", counts(a))
    if name == "writer":
        for view, groups in observations[0].items():
            print(view, sum(len(vals) > 1 for vals in groups.values()), "ambiguous out of", len(groups))
```

</details>
