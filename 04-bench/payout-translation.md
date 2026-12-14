# Can a task and a machine run the same payout?

**For the existing payout, yes, within the cases tested.** I translated its handlers into a resumable loop and generated the six working states in the opposite direction from a restricted task. They agreed on 436 SQLite scenarios, including swaps between the three implementations mid-request. Then a small change to the retry policy broke my task translator. The compiler and TLC both accepted the wrong result.

This is a 13 December 2026 experiment on [PayoutFlow](exp2-payout/payout.gamma) at `f841503`. The probes below run outside the checkout. The Rust compiler and SQLite store are real. The new task language remains a [design](../03-designs/gamma-from-scratch.md). The probes implement two pieces of it using Python and JavaScript. They provide neither a general equivalence theorem nor a test of every promise in the [new payout policy](../03-designs/payout-contract.md).

## Two translations

**Old machine on top of a task.** I copied the Rust parser into a disposable reader and exported the original syntax tree. A separate translator emitted a JavaScript generator with a receive loop, a saved record for the current state and a branch for each input. It translates initialization and all six nonterminal states, including all 20 `on` handlers. On each delivery the driver creates a fresh generator from the durable record, supplies one event and takes one decision. No suspended JavaScript stack survives. The generated loop replaces the original `init` and `step` entirely. It shares the original approval and amount helpers, metadata, context extraction, migration function and the SQLite store.

The loop has a powerful primitive. It can return a whole decision to the [store](../runtime/src/sqlite-store.ts#L362) that commits the next record, timers, outbox and queue replay together. A task restricted to waiting for individual service results lacks this operation. The translation preserves the explicit state variable. It cannot recover the author's preferred arrangement of functions from a switch.

**Task on top of the old machine.** The input is a small plan, roughly `all(budget, compliance, 30s)`, `first_valid(Approve, 24h)`, then `settle`. Templates implement the two named checks, cancellation, drain and approval. A Python generator implements the settlement loop. A compiler explores its replies and symbolic conditions and emits an old-style handler for each named wait. The original declarations, state schemas, migration and contract are reused for the baseline. No original handler body is imported. I supplied the suspension names and fields by hand. This tests a fixed library of operations and a loop, well short of arbitrary tasks or a parser for the proposed syntax.

| What the task does | What remains durable while it waits |
|---|---|
| Await both checks | `Checking` with each outstanding handle, original timer, queued approvals and active requests |
| Stop early and clean up | `Draining` with remaining handles, cancellation commands and eventual result |
| Await a valid approval | `WaitingApproval` with one timer, preserved across invalid approvals |
| Await the bank, look up an uncertain result, sleep before retry | `Paying`, `Reconciling` and `RetryWait` with the same stored payment |

## What matched

Each scenario ran four times. The original was the reference. I compared the generator, the newly generated Gamma machine and a run rotating original → generator → generated machine on successive calls. All **9,516 paired snapshots** agreed after creation and dispatch. These are repeated observations within 436 scripted schedules. Each run reopened the database once with the same boot ID, for 1,744 reopens. The process stayed alive.

The observations include the dispatch result, emitted logs, saved state, timer names, due times and status, ordered queued payloads, command payloads, attempt numbers, generations, timeouts, cutoffs and status. Separate expectations check final result, number of payment commands, approver, amount and key. Inputs exercise both check orders, invalid and competing early approvals, cancellation, late replies, failed drains followed by retries, timeouts, lost replies, cutoff and five attempts. Replies are scripted against SQLite claims. No service receives money. There is no comparison of raw database bytes, private row IDs, unrelated clients or every interleaving.

Each of the three implementations also passed the eight existing [payout tests](exp2-payout/tests/torture-and-parity.test.ts) with just the import changed. Those include a version change with one check outstanding. The loop reuses migration, so this does not establish that a compiler can infer a migration.

## The retry that broke translation

I added a test policy. A refusal on the first call ends in `Rejected`. After a timeout and an inconclusive lookup, a later refusal routes to `NeedsReconciliation`. This deliberately simplified rule tests memory across a wait. A real bank would need to specify [what its refusal proves](../03-designs/payout-contract.md).

```text
attempt 1 → timeout → lookup missing → wait 5 seconds → attempt 2 → fatal
```

| Implementation | Outcome |
|---|---|
| Direct generator with a local `first` flag | NeedsReconciliation |
| Translator reusing the first handler it built for `Paying` | Rejected |
| Translator given an explicit test of the stored `p.attempts > 1` | NeedsReconciliation |

The broken translation emitted **byte-for-byte the same Gamma source as before the policy change**. The label was correct. The value needed at that label was missing. The old compiler never saw the new rule. All baseline comparisons could pass and both backends could agree on the old behavior. The new test distinguishes them by running the source generator independently. A real compiler must capture every live value, establish that it can be reconstructed or reject the program. A compatible upgrade must do the same for the old stored record.

## Two kinds of green TLC result

| Change | SQLite observation | Generated model and TLC |
|---|---|---|
| After budget passes, change `stay Checking` to `enter Checking` | At 100 ms, the compliance claim was cancelled. Its reply was treated as stale. The 30,000 ms timer was replaced by one due at 30,100 ms. | The model lost the outstanding request. All existing checks passed anyway. A separate invariant failed after one step. |
| Change a strict 24-hour approval window to one hour | A valid approval at hour two opened a payment under one policy and expired under the other. | Identical TLA+ and configuration apart from source comments. Both passed with 51 distinct states. |
| Change the attempt limit from five to two | After the second inconclusive lookup one waited to retry, the other stopped for review. | Again identical apart from comments. Both passed with 50 distinct states. |

The extra invariant asks that each live check in `Checking` has its corresponding request outstanding and conversely. This works for two distinct operation names. The [old exporter](https://github.com/miguelbranco80/gamma/blob/4f4accc2e45063cad01e0ab0263d3e153d555aba/compiler/src/codegen_tla.rs) retained enough information to ask that question. No invariant over the unchanged model alone can distinguish the other two pairs. The original and the generated baseline both passed with 50 distinct states. This count is no evidence of semantic equivalence.

The strict variants are fresh instances with their own v1 schema. They store the approval deadline at the successful join and compare it on approval. I checked one millisecond before, at and one millisecond after expiry, before pumping the timer. The baseline accepted all three. The strict variant accepted only the first. This change covers late approvals only. It does not upgrade old records, handle every competing event or fix the earlier check deadline.

## Where a shared runtime hides mistakes

- **Atomic replay.** Queue a bad approval and a good one, deliver both passes, then cancel. The unmodified loop reaches `Paying` before cancellation. Suppressing replay at the join to simulate yielding to the caller early lets cancellation reach `Cancelled`. This models the first observable difference, without building a second scheduler.
- **Storage.** Replace 100 with 1 just before writing the bank command. All three implementations still agree. An independent check on the stored amount detects the substitution.
- **Correlation.** Issue `Service.check("A")` and `Service.check("B")` together. Deliver a payload-free `Pass` from either one at the same time in separate runs. SQLite retires the right row. The [handler interface](https://github.com/miguelbranco80/gamma/blob/4f4accc2e45063cad01e0ab0263d3e153d555aba/compiler/src/codegen_ts.rs#L374) exposes the same state, event kind, no payload and the same clock in both runs. Reading `attempt_id` fails with `E0104`. Any deterministic choice of the completed job is wrong in one run. Returning `Pass(id)` allows correct routing with honest labels. Supplying A for B also passes, so that fix moves trust to the adapter. Distinct operation names avoid this ambiguity for this fixed pair. The generated TLA+ set collapses the two equal operation names.
- **Versioning.** Removing v1 and the migration from a fresh v2 example passes `gamma check` and `gamma build`. TypeScript then reports an absent `PayoutFlowStateV1` and `migrateV1ToV2`. The replay below expects these errors only in the isolated negative control.

## Reproduce

Run from the repository root after `npm install` with Git history for `f841503`, Bash, Python 3.9+, Cargo, Node 24, Java 21 and `tools/tla2tools.jar` or set `TLC_JAR` to an absolute jar location. The temporary parser needs Serde 1.0.228 and serde_json 1.0.149, available in the local Cargo cache here. The run used TypeScript 7.0.2 and TLC revision `ee917f6`. Expect the one invariant violation, the unknown identifier and the two missing TypeScript names described above. They are asserted negative controls. The script leaves the generated programs, databases and TLC logs in the printed temporary directory.

```bash
bash -eu <<'RUN'
repo=$PWD
export TLC_JAR=${TLC_JAR:-"$repo/tools/tla2tools.jar"}
work=$(mktemp -d)
echo "$work"
git archive f841503b479d349324509624d142718b6f431afe compiler runtime 04-bench/exp2-payout | tar -xf - -C "$work"
python3 - "$work" <<'PY'
import sys,re,pathlib
doc=pathlib.Path("04-bench/payout-translation.md").read_text()
for name,src in re.findall(r"^#### File ([\w.]+)\n\n```\w+\n(.*?)^```$",doc,re.M|re.S):
    (pathlib.Path(sys.argv[1])/name).write_text(src)
PY
cd "$work"
echo '{"type":"module"}' > package.json
mkdir -p node_modules/@gamma
ln -s ../../runtime node_modules/@gamma/runtime
ln -s "$repo/node_modules/.bin" node_modules/.bin
ln -s "$repo/node_modules/@types" node_modules/@types
bash prepare.sh
bash models.sh
bash pair.sh
node compare.mjs
bash extras.sh
RUN
```

<details>
<summary>Disposable translators, driver and negative controls</summary>

### Sources

#### File prepare.sh

```bash
set -eu
g=compiler/target/release/gamma
p=04-bench/exp2-payout
cargo build --offline --manifest-path compiler/Cargo.toml --release
"$g" build "$p/payout.gamma" orig.ts
cp "$p/approval.gamma" .
mkdir -p reader/src
cp compiler/src/{ast,parser}.rs reader/src/
cat > reader/Cargo.toml <<'TOML'
[package]
name="reader"
version="0.1.0"
edition="2021"
[dependencies]
serde={version="=1.0.228",features=["derive"]}
serde_json="=1.0.149"
TOML
python3 - <<'PY'
from pathlib import Path
p=Path('reader/src/ast.rs')
p.write_text(p.read_text().replace('derive(Debug, Clone)', 'derive(Debug, Clone, serde::Serialize)'))
PY
cat > reader/src/main.rs <<'RS'
mod ast;
mod parser;
fn main() {
    let text = std::fs::read_to_string(std::env::args().nth(1).unwrap()).unwrap();
    let program = parser::Parser::parse_source(&text).unwrap();
    println!("{}", serde_json::to_string(&program).unwrap());
}
RS
cargo run --quiet --manifest-path reader/Cargo.toml -- "$p/payout.gamma" > old.json
```

#### File machine_to_task.py

```python
import json, re
p = json.load(open("old.json"))
m = p["machine"]
states = {s["state_tag"]: s for s in m["handlers"]}
ops = {}
for api in p["externals"]:
    for decl in api["ops"]:
        op, = decl.values()
        ops[api["name"]+"."+op["name"]] = op

def camel(x): return re.sub("_(.)", lambda a: a[1].upper(), x)
def pairs(fields): return ",".join(camel(k)+":"+expr(v) for k,v in fields)
def tag(name, value):
    val = "" if value == "Unit" else ",value:"+(
        "{"+pairs(value["Fields"])+"}" if "Fields" in value else expr(value["Expr"]))
    return '{tag:"'+name+'"'+val+'}'

def expr(e):
    (k,x), = e.items()
    if k in ("StrLit","IntLit"): return json.dumps(x[0])
    if k == "Ident": return camel(x["name"])
    if k == "Field": return expr(x["base"])+"."+camel(x["field"])
    if k == "BinOp": return "("+expr(x["lhs"])+x["op"]+expr(x["rhs"])+")"
    if k == "Variant": return tag(x["tag"],x["payload"])
    if k == "RecordLit": return "{"+pairs(x["fields"])+"}"
    if k == "RecordWith": return "{..."+expr(x["base"])+","+pairs(x["updates"])+"}"
    if k == "Call" and (x["module"], x["callee"]) == ("Approval","verify"):
        return "Approval.verify("+",".join(map(expr,x["args"]))+")"
    raise ValueError(e)

def bind(name, value):
    if name: print("const",camel(name),"=",value+";")

def stmts(ss):
    for statement in ss:
        (k,x), = statement.items()
        if k == "Let": bind(x["name"],expr(x["value"]))
        elif k == "Close": pass  # already checked, erased like the original
        elif k == "IfLet":
            v = expr(x["scrutinee"])
            print('if ('+v+'.tag==="'+x["tag"]+'"){')
            bind(x["binding"],v+".value")
            stmts(x["then_stmts"])
            print("} else {")
            stmts(x["else_stmts"])
            print("}")
        elif k in ("Send","Emit"):
            name = x["external"]+"."+x["op"]
            op = ops[name]
            assert len(op["params"]) == len(x["args"]) and not x.get("bind")
            args = {n or par["name"]:v for par,(n,v) in zip(op["params"],x["args"])}
            if k == "Send":
                print("outboxCmds.push({attemptId:alloc(),readonly:"+json.dumps(op["readonly"])+",")
                print("timeoutMs:"+expr(args.pop("timeout"))+",")
                if "safe_until" in args: print("safeUntilMs:"+expr(args.pop("safe_until"))+",")
            else: print("emits.push({")
            print('kind:"'+name+'",payload:{'+pairs(args.items())+'}});')
        else: raise ValueError(statement)

def block(b):
    stmts(b["stmts"])
    (k,x), = b["tail"].items()
    if k == "If":
        print("if("+expr(x["cond"])+"){")
        block(x["then_block"])
        print("} else {")
        block(x["else_block"])
        print("}")
    elif k == "Match":
        v = "v"+str(x["line"])
        bind(v,expr(x["scrutinee"]))
        print("switch("+v+".tag){")
        for a in x["arms"]:
            print('case "'+a["tag"]+'":{')
            bind(a["binding"],v+".value")
            block(a["block"])
            print("}")
        print("default:throw Error('invalid tag')}")
    else:
        assert k in ("Enter","Stay")
        dest = x["state_tag"]
        t = states.get(dest,{}).get("timer")
        print("frame="+tag(dest,x["payload"])+";")
        if k == "Enter":
            print("entered=true;")
            if t: print('timers.push({name:"'+t["event_name"]+'",delayMs:'+str(t["duration_ms"])+'});')
        print("break decide;")

print("""
import {payoutFlowMachine as meta, Approval, assertAmount} from "./orig.ts"
function* task(frame,{req,amount}) {
  while(!frame || !meta.terminalTags.has(frame.tag)) {
    const {event,now,alloc} = yield frame
    const emits=[], outboxCmds=[], timers=[]
    let entered=false, deferred=false
    decide: {
      if(!frame){ assertAmount(amount);
""")
block(m["init"]["body"])
print("} switch(frame.tag) {")
for name,s in states.items():
    print('case "'+name+'":{')
    bind(s["binding"],"frame.value")
    print("switch(event.kind){")
    for key,_ in s["defers"]: print('case "'+key+'":deferred=true; break decide;')
    for on in s["ons"]:
        for pat in on["patterns"]:
            print('case "'+pat["event_key"]+'":')
        print("{")
        bind(pat["binding"],"event.payload")
        block(on["body"])
        print("}")
    print("default:break decide;}}")
print("""
        default:throw Error("invalid frame")
      }
    }
    yield {nextState:frame,entered,...(deferred?{deferred}:{}),
           emits,outboxCmds,timers,cancelledAttempts:[]}
  }
}
function resume(frame,event,alloc,now,ctx) {
  const g=task(frame,ctx)
  g.next()
  return g.next({event,alloc,now}).value
}
export const loop={...meta,init:(_,a,n,c)=>resume(null,null,a,n,c),step:resume}
""")
```

#### File settle.py

```python
# Only symbolic commands. During compilation no real call or timer runs.
def settle(limit,policy):
    first = True
    issue = "send Bank.bank_payout(token, amount, key, timeout: 10s, safe_until: safe_until)"
    payment = "PaymentV2 { token: token, key: key, attempts: 1, safe_until: safe_until }"
    review = "NeedsReconciliation(p.key)"
    def log(name): return 'emit Host.log("'+name+'", req)'
    while True:
        reply = yield ("Paying","Bank.bank_payout",
                       ["Paid(receipt)","Fatal(why)","Expired","TimedOut","UncertainCrash"],
                       issue,payment)
        if reply=="Paid": return log("payout_paid"), "Paid(receipt)"
        if reply=="Fatal":
            if policy=="local" and not first: return log("uncertain_fatal"),review
            if policy=="stored" and (yield "p.attempts > 1"): return log("uncertain_fatal"),review
            return 'emit Host.log_reason("payout_fatal", why)', "Rejected(why)"
        if reply=="Expired": return log("payout_expired_reconcile"), review
        lookup = yield ("Reconciling","Bank.bank_lookup",["Found(receipt)","NotFound","TimedOut"],
                        "send Bank.bank_lookup(p.key, timeout: 5s) "+log("payout_reconciling"),"p")
        if lookup=="Found": return log("payout_reconciled_paid"), "Paid(receipt)"
        if (yield "now >= p.safe_until"): return log("payout_past_safe_until"), review
        if (yield "p.attempts >= "+str(limit)): return log("payout_max_attempts"), review
        yield ("RetryWait","after 5s => RetryNow",["RetryNow"],log("payout_retry_scheduled"),"p")
        if (yield "now >= p.safe_until"): return log("payout_past_safe_until"), review
        first = False
        issue = "send Bank.bank_payout(p.token, amount, p.key, timeout: 10s, safe_until: p.safe_until) "+log("payout_retrying")
        payment = "p with { attempts: p.attempts + 1 }"

def compile_settle(limit,policy):
    handlers = {}
    def expand(path):
        task = settle(limit,policy)
        try:
            wait = next(task)
            for choice in path: wait = task.send(choice)
        except StopIteration as done:
            log,dest = done.value
            return log+" enter "+dest
        if isinstance(wait,str):
            return ("if "+wait+" { "+expand(path+[True])+" } else { "+expand(path+[False])+" }")
        label,op,replies,commands,frame = wait
        if label not in handlers:
            # Unsafe assumption under test. A label alone determines how execution resumes.
            timer = op.startswith("after ")
            handlers[label] = [f"state {label}(p) "+(op if timer else "")+" { ignore Cancel, Approve"]
            for reply in replies:
                event = reply if timer else op+"::"+reply
                body = expand(path+[reply.split("(")[0]])
                handlers[label].append(f"on {event} => {{ {body} }}")
            handlers[label].append("}")
        return commands+f" enter {label}({frame})"
    start = expand([])
    return start,"\n".join(s for block in handlers.values() for s in block)
```

#### File task_to_machine.py

```python
from pathlib import Path
from settle import compile_settle
base = Path("04-bench/exp2-payout/payout.gamma").read_text()
# Restricted plan. No old handlers are copied.
plan = [("all", ("budget","compliance"), "30s"),
        ("first_valid","Approve","24h"), ("settle",)]
def lower(plan,strict=False,attempts=5,policy="old"):
    start,settlement = compile_settle(attempts,policy)
    (join, branches, limit),(wait,approval,duration),tail = plan
    assert (join,wait,approval,tail)==("all","first_valid","Approve",("settle",))
    assert len(branches)==2 and set(branches)=={"budget","compliance"}
    out = [base[:base.index("  init()")]]
    def L(s): out.append(s)
    def slots(x,y,last=""):
        return "{ budget: "+x+", compliance: "+y+last+" }"
    def remaining(which,last=""):
        args = ["None" if k==which else "Some(live)" for k in ("budget","compliance")]
        return slots(*args,last)
    def cancel(k): return f"send Checks.cancel_{k}(req, live.check_id, timeout: 5s)"
    def cancel_all():
        for k in branches: L(f"if let Some(live) = s.{k} {{ {cancel(k)} }}")
    L("init() => {")
    for k in branches:
        L(f'let {k}_job = {k.title()}CheckHandle {{ check_id: req + ":{k}" }}')
        L(f"send Checks.run_{k}(req, amount, timeout: 10s)")
    L('emit Host.log("payout_started", req)')
    L("enter Checking "+slots("Some(budget_job)","Some(compliance_job)")+" }")
    L(f"state Checking(s) after {limit} => CheckTimedOut {{ defer {approval}")
    for k,other in zip(branches, reversed(branches)):
        for outcome in ["Pass","Fail(why)"]:
            L(f"on Checks.run_{k}::{outcome} => match s.{k} {{ Some(done) => {{ close done")
            if outcome=="Pass":
                L(f'emit Host.log("{k}_passed", req) match s.{other} {{')
                L("Some(live) => stay Checking "+remaining(k))
                L("None => enter WaitingApproval { notes: None"+
                  (", deadline: now + "+duration if strict else "")+" }")
            else:
                L(f'emit Host.log_reason("{k}_failed", why) match s.{other} {{')
                L("Some(live) => { "+cancel(other)+" enter Draining "+
                  remaining(k,", target: ToRejected(why)")+" }")
                L("None => enter Rejected(why)")
            L("} } None => stay Checking(s) }")
    for cause,target,log in [
        (" | ".join([f"Checks.run_{k}::{{TimedOut | UncertainCrash}}" for k in branches]+
                   ["CheckTimedOut"]),'ToRejected("checks_timed_out")',"checks_timed_out_draining"),
        ("Cancel","ToCancelled","payout_cancelling")]:
        L("on "+cause+" => {")
        cancel_all()
        L(f'emit Host.log("{log}", req) enter Draining '+
          slots("s.budget","s.compliance",", target: "+target)+" }")
    L("} state Draining(d) { ignore Cancel, Approve")
    for k,other in zip(branches, reversed(branches)):
        L(f"on Checks.cancel_{k}::Drained => match d.{k} {{ Some(done) => {{ close done")
        L(f"match d.{other} {{ Some(live) => stay Draining "+remaining(k,", target: d.target"))
        L('''None => match d.target {
          ToCancelled => { emit Host.log("payout_cancelled", req) enter Cancelled }
          ToRejected(why) => { emit Host.log_reason("payout_rejected", why) enter Rejected(why) }
        } } } None => stay Draining(d) }''')
        L(f"on Checks.cancel_{k}::{{TimedOut | UncertainCrash}} => {{")
        L(f'if let Some(live) = d.{k} {{ {cancel(k)} emit Host.log("drain_{k}_retry", req) }}')
        L("stay Draining(d) }")
    L(f"}} state WaitingApproval(w) after {duration} => ApprovalExpired {{")
    expire = '{ emit Host.log("approval_expired", req) enter Rejected("approval_expired") }'
    L("on "+approval+"(a) =>")
    if strict:
        # Use a clean v1 schema for fresh instances in a separate database.
        out[0] = (out[0][:out[0].index("states v1")] +
                  out[0][out[0].index("states v2"):out[0].index("migrate v1")] +
                  out[0][out[0].index("machine PayoutFlow("):]).replace(
                      "notes: Option<String>", "notes: Option<String>, deadline: Instant")
        out[0] = out[0].replace("version 2","version 1").replace("states v2","states v1")
        L("if now >= w.deadline "+expire+" else {")
    L('''match Approval.verify(req, a.who, a.sig, a.epoch) {
        Ok(token) => {
          let key = "payout:" + req
          let safe_until = now + 6d
          emit Host.log("approval_accepted", req)
          '''+start+'''
        }
        Err(why) => {
          emit Host.log_reason("approval_invalid", why)
          stay WaitingApproval(w)
        }
    }''')
    if strict: L("}")
    L('on Cancel => { emit Host.log("payout_cancelled", req) enter Cancelled }')
    L("on ApprovalExpired => "+expire+" }")
    L(settlement+"\n}\n"+base[base.index("contract {"):])
    return "\n".join(out)
for label,source in (("lost",lower(plan,policy="local")),("stored",lower(plan,policy="stored")),
                     ("two",lower(plan,attempts=2)),("macro",lower(plan)),("strict",lower(plan,True)),
                     ("short",lower([plan[0],("first_valid","Approve","1h"),plan[2]],True))):
    Path(label+".gamma").write_text(source)
Path("bad.gamma").write_text(base.replace("Some(ch) => stay Checking { budget: None",
                                         "Some(ch) => enter Checking { budget: None",1))

assert Path("lost.gamma").read_bytes() == Path("macro.gamma").read_bytes()
from settle import settle
def direct(policy):
    t=settle(5,policy)
    assert next(t)[0]=="Paying"
    assert t.send("TimedOut")[0]=="Reconciling"
    assert t.send("NotFound")=="now >= p.safe_until"
    assert t.send(False)=="p.attempts >= 5"
    assert t.send(False)[0]=="RetryWait"
    assert t.send("RetryNow")=="now >= p.safe_until"
    assert t.send(False)[0]=="Paying"
    try:
        assert t.send("Fatal")=="p.attempts > 1" and policy=="stored"
        t.send(True)
    except StopIteration as done:
        return done.value[1]
assert direct("old")=="Rejected(why)"
assert direct("local")==direct("stored")=="NeedsReconciliation(p.key)"
```

#### File models.sh

```bash
set -eu
g=compiler/target/release/gamma
python3 machine_to_task.py > loop.mjs
python3 task_to_machine.py
cp 04-bench/exp2-payout/payout.gamma base.gamma
for f in base macro bad strict short two lost stored; do
  "$g" build "$f.gamma" "$f.ts"
  "$g" tla "$f.gamma" "$f"
done

for suffix in tla cfg; do
  diff <(grep -v 'GENERATED by' macro/PayoutFlow.$suffix) <(grep -v 'GENERATED by' two/PayoutFlow.$suffix)
  diff <(grep -v 'GENERATED by' strict/PayoutFlow.$suffix) <(grep -v 'GENERATED by' short/PayoutFlow.$suffix)
done
runmodel() {
  (cd "$1" && java -XX:+UseParallelGC -cp "$TLC_JAR" tlc2.TLC -workers 1 -cleanup -config "$2".cfg "$2" > "$2".log)
}
for f in base macro bad strict short two lost stored; do
  runmodel "$f" PayoutFlow
  grep -E "No error|distinct states found" "$f/PayoutFlow.log"
  cat > "$f/Observer.tla" <<'TLA'
---- MODULE Observer ----
EXTENDS PayoutFlow
LiveCheckHasRequest == (state = "Checking") =>
    /\ (lin_budget <=> ("Checks.run_budget" \in outbox))
    /\ (lin_compliance <=> ("Checks.run_compliance" \in outbox))
====
TLA
  cp "$f/PayoutFlow.cfg" "$f/Observer.cfg"
  echo 'INVARIANT LiveCheckHasRequest' >> "$f/Observer.cfg"
  if [ "$f" = bad ]; then
    if runmodel bad Observer; then exit 1; fi
    grep 'Invariant LiveCheckHasRequest is violated' bad/Observer.log
  else
    runmodel "$f" Observer
    grep "No error" "$f/Observer.log"
  fi
done
```

#### File pair.gamma

```gamma
module Pair
version 1
external Service {
  send check(id: String, timeout: Duration) -> Pass | TimedOut | UncertainCrash
}
event { Cancel }
states v1 { Checking(String) terminal Stopped }
machine Pair() uses Service {
  init() => {
    send Service.check("A", timeout: 10s)
    send Service.check("B", timeout: 10s)
    enter Checking("neither")
  }
  state Checking(complete) {
    on Service.check::Pass => stay Checking("A")
    on Service.check::{TimedOut | UncertainCrash} => enter Stopped
    on Cancel => enter Stopped
  }
}
```

#### File pair.sh

```bash
set -eu
g=compiler/target/release/gamma
"$g" build pair.gamma pair.ts
"$g" tla pair.gamma pair
sed 's/stay Checking("A")/if attempt_id == 1 { stay Checking("A") } else { stay Checking("B") }/' pair.gamma > try.gamma
if "$g" check try.gamma > try.log 2>&1; then exit 1; fi
grep E0104 try.log
sed -e 's/-> Pass |/-> Pass(String) |/' -e 's/::Pass => stay Checking("A")/::Pass(id) => stay Checking(id)/' pair.gamma > echo.gamma
"$g" build echo.gamma echo.ts
node --input-type=module <<'JS'
import assert from "node:assert/strict"
import {SqliteGammaStore} from "./runtime/src/index.ts"
import {pairMachine as plain} from "./pair.ts"
import {pairMachine as named} from "./echo.ts"
function first(m,i,lie=false) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"b",nowMs:()=>0})
  db.createInstance(m,"x",{})
  const c=db.claimPendingOutbox("x",0)[i]
  const {attemptId,claimGen,kind,payload}=c
  const event={attemptId,claimGen,kind:kind+"::Pass"}
  if(m===named) event.payload=lie?"A":payload.id
  const reply=db.dispatchEvent(m,"x",event)
  assert(reply.accepted)
  const pending=db.db.prepare("SELECT payload_json FROM outbox WHERE status='Dispatched'").all()
  assert.equal(pending.length,1)
  assert.notEqual(JSON.parse(pending[0].payload_json).id,payload.id)
  db.close()
  return reply.state.value
}
assert.deepEqual([first(plain,0),first(plain,1)],["A","A"])
assert.deepEqual([first(named,0),first(named,1)],["A","B"])
assert.equal(first(named,1,true),"A")
console.log("reply order and substituted label controls confirmed")
JS
node_modules/.bin/tsc --noEmit --strict --target ES2023 --module NodeNext --types node \
  --skipLibCheck --allowImportingTsExtensions --noImplicitReturns --noUncheckedIndexedAccess \
  orig.ts macro.ts bad.ts strict.ts short.ts pair.ts echo.ts two.ts lost.ts stored.ts
```

#### File compare.mjs

```javascript
import assert from "node:assert/strict"
import {mkdtempSync} from "node:fs"
import {SqliteGammaStore} from "./runtime/src/index.ts"
import {payoutFlowMachine as two} from "./two.ts"
import {payoutFlowMachine as lost} from "./lost.ts"
import {payoutFlowMachine as stored} from "./stored.ts"
import {loop} from "./loop.mjs"
import {payoutFlowMachine as old} from "./orig.ts"
import {payoutFlowMachine as macro} from "./macro.ts"
import {payoutFlowMachine as bad} from "./bad.ts"
import {payoutFlowMachine as strict} from "./strict.ts"
import {payoutFlowMachine as short} from "./short.ts"

const dir=mkdtempSync("./db-"), day=86400000
let identity=0, cases=0, compares=0, reopens=0
const stops = new Set(), coverage = new Set()
function drive(machines, script, fault="") {
  const id="p"+(++identity), dbPath=dir+"/"+fault+(machines.length>1?"mix":machines[0].name)+".db"
  let now=0, index=0, store, state
  const history=[], claims={}, spec={req:"7",amount:100}
  const machine=()=>machines[index%machines.length]
  function open(){
    store=new SqliteGammaStore({dbPath,bootId:"live",nowMs:()=>now})
    if(fault==="split") store.shouldReplayDeferred=()=>false
    if(fault==="wrong") {
      const persist=store.persistTransitionInTx.bind(store)
      store.persistTransitionInTx=(...a)=>{
        for(const cmd of a[4].outboxCmds) if(cmd.kind==="Bank.bank_payout") cmd.payload.amount=1
        return persist(...a)
      }
    }
  }
  function rows(sql){return store.db.prepare(sql).all(id)}
  function snapshot(event,acc){
    state=store.getState(id).state
    const timers=rows("SELECT name,due_at_ms,status FROM timers WHERE instance_id=? ORDER BY timer_id")
    const q=rows("SELECT event_json FROM deferred_inbox WHERE instance_id=? ORDER BY seq")
    const out=rows("SELECT attempt_id,claim_gen,status,kind,payload_json,readonly,timeout_ms,safe_until_ms FROM outbox WHERE instance_id=? ORDER BY attempt_id")
    history.push(JSON.parse(JSON.stringify({event,acc,state,timers,q,out})))
    index++
  }
  const roles={b:"run_budget",c:"run_compliance",B:"cancel_budget",C:"cancel_compliance",p:"bank_payout",l:"bank_lookup"}
  open()
  snapshot("init",store.createInstance(machine(),id,spec))
  for (const action of script){
    if(action==="|"){
      store.close()
      open()
      reopens++
      assert.deepEqual(store.getState(id).state,state)
      continue
    }
    if(typeof action==="number"){ now+=action;continue }
    let e
    if(action==="cancel") e={kind:"Cancel"}
    else if(action==="tick"){
      const t=store.findDueTimers(id,now)[0]
      assert(t)
      e={kind:t.name,timerId:t.timerId,payload:{at:t.dueAtMs}}
    }else if(["x","a","z"].includes(action)){
      e={kind:"Approve",payload:{who:action,sig:action==="x"?"bad":"sig:7:"+action,epoch:1}}
    }else{
      for(const c of store.claimPendingOutbox(id,now)) claims[c.kind.split(".")[1]]=c
      const [k,reply]=action.split(":"), claim=claims[roles[k]]
      assert(claim,action)
      const {attemptId,claimGen,kind}=claim
      e={kind:kind+"::"+reply,attemptId,claimGen}
      if(["Paid","Found"].includes(reply)) e.payload="receipt"
      if(["Fatal","Fail"].includes(reply)) e.payload="no"
    }
    const prior=state.tag
    const acc=store.dispatchEvent(machine(),id,e)
    if(acc.accepted) coverage.add(prior+" "+e.kind)
    snapshot(action,acc)
  }
  store.close()
  return history
}
function compare(script,want,calls,who){
  const ref=drive([old],script)
  for(const ms of [[loop],[macro],[old,loop,macro]]){
    const copy=drive(ms,script)
    assert.deepEqual(copy,ref,JSON.stringify(script))
    compares+=ref.length
  }
  const result=ref.at(-1)
  stops.add(result.state.tag)
  assert.equal(result.state.tag,want,JSON.stringify(script))
  const sent=result.out.filter(o=>o.kind==="Bank.bank_payout")
  assert.equal(sent.length,calls)
  for(const o of sent) {
    const p=JSON.parse(o.payload_json)
    assert.equal(p.amount,100)
    assert.equal(p.token.approver,who)
    assert.equal(p.key,"payout:7")
  }
  cases++
}
const checks=["b:Pass","c:Pass"]
for(const [a,b] of [["b","c"],["c","b"]]){
  const A=a.toUpperCase(), B=b.toUpperCase()
  for(const early of [[],["x"],["a"],["x","a"],["a","z"],["z","a"]]){
    const first=early.find(x=>x!=="x")
    for(const split of [...Array(early.length+1).keys()]){
      const left=[...early.slice(0,split),100,a+":Pass","|",...early.slice(split)]
      compare([...left,"cancel",b+":Pass",B+":TimedOut",B+":Drained"],"Cancelled",0)
      compare([...left,29900,"tick",B+":Drained"],"Rejected",0)
      compare([...left,b+":Fail"],"Rejected",0)
      for(const reason of ["TimedOut","UncertainCrash"]){
        compare([...left,b+":"+reason,B+":UncertainCrash",B+":Drained"],"Rejected",0)
      }
      const both=[...left,b+":Pass"]
      if(!first){
        compare([...both,"cancel"],"Cancelled",0)
        compare([...both,day,"tick"],"Rejected",0)
      }
      const pay=[...both,...(first?[]:["x","a"])]
      for(const [end,state,n] of [
        [["cancel","p:Paid"],"Paid",1],
        [["p:Fatal"],"Rejected",1],
        [["p:Expired"],"NeedsReconciliation",1],
        [["p:UncertainCrash","l:Found"],"Paid",1],
        [["p:UncertainCrash","l:TimedOut",5000,"tick","p:Paid"],"Paid",2],
        [["p:TimedOut","l:NotFound",6*day,"tick"],"NeedsReconciliation",1],
        [["p:TimedOut",6*day,"l:NotFound"],"NeedsReconciliation",1],
        [[...Array(4).fill(["p:TimedOut","l:NotFound",5000,"tick"]).flat(),
            "p:TimedOut","l:NotFound"],"NeedsReconciliation",5],
      ]) compare([...pay,...end],state,n,first??"a")
    }
    compare([...early,a+":Fail","|",b+":Pass",B+":Drained"],"Rejected",0)
    for(const why of [["cancel"],[30000,"tick"],[a+":UncertainCrash"],[a+":TimedOut"]]){
      compare([...early,...why,"|",A+":Drained",B+":Drained"],why[0]==="cancel"?"Cancelled":"Rejected",0)
    }
  }
}
assert.deepEqual([cases,compares,reopens],[436,9516,1744])
console.log({cases,compares,reopens,stops:[...stops]})
console.log([...coverage].sort())
const run=(m,s,f)=>drive([m],s,f).at(-1)
for(const [t,expected] of [[day-1,"Paying"],[day,"Rejected"],[day+1,"Rejected"]]){
  assert.equal(run(strict,[...checks,t,"a"]).state.tag,expected)
  assert.equal(run(macro,[...checks,t,"a"]).state.tag,"Paying")
}
assert.equal(run(short,[...checks,7200000,"a"]).state.tag,"Rejected")
assert.equal(run(strict,[...checks,7200000,"a"]).state.tag,"Paying")
const twice=[...checks,"a","p:TimedOut","l:NotFound",5000,"tick","p:TimedOut","l:NotFound"]
assert.equal(run(two,twice).state.tag,"NeedsReconciliation")
assert.equal(run(macro,twice).state.tag,"RetryWait")
const lateFatal=[...checks,"a","p:TimedOut","l:NotFound",5000,"tick","p:Fatal"]
assert.equal(run(lost,lateFatal).state.tag,"Rejected")
assert.equal(run(stored,lateFatal).state.tag,"NeedsReconciliation")
assert.equal(run(stored,[...checks,"a","p:Fatal"]).state.tag,"Rejected")
const after=[100,"b:Pass","c:Pass"]
for(const [m,t,d] of [[old,"WaitingApproval",30000],[bad,"Checking",30100]]){
  const x=run(m,after)
  assert.equal(x.state.tag,t)
  assert.equal(x.acc.duplicate,m===bad)
  assert.equal(x.timers[0].due_at_ms,30000)
  if(m===bad) assert.equal(x.timers[1].due_at_ms,d)
}
const race=["x","a",...checks,"cancel"]
assert.equal(run(loop,race).state.tag,"Paying")
assert.equal(run(loop,race,"split").state.tag,"Cancelled")
const poisoned=[old,macro,loop].map(m=>run(m,race,"wrong").out.at(-1))
assert.deepEqual(poisoned[0],poisoned[1])
assert.deepEqual(poisoned[0],poisoned[2])
assert.equal(JSON.parse(poisoned[0].payload_json).amount,1)
console.log("deadline, re-entry, replay and storage controls confirmed")
```

#### File extras.sh

```bash
set -eu
p=04-bench/exp2-payout
for which in orig macro loop; do
  if [ "$which" = loop ]; then
    echo 'import {loop as payoutFlowMachine} from "../../../loop.mjs";' > "$p/tests/probe.ts"
  else
    echo "import {payoutFlowMachine} from \"../../../$which.ts\";" > "$p/tests/probe.ts"
  fi
  sed -e '/^  payoutFlowMachine,$/d' -e 's|../src/generated/payout-flow.ts|../../../orig.ts|' \
      "$p/tests/torture-and-parity.test.ts" >> "$p/tests/probe.ts"
  node --test "$p/tests/probe.ts" > "$which.log"
  grep -E 'pass |fail ' "$which.log"
done
# Fresh-only v2 without v1. Verify that this remains a negative control.
sed -e 's/version 1$/version 2/' -e 's/states v1 {/states v2 {/' strict.gamma > orphan.gamma
compiler/target/release/gamma check orphan.gamma
compiler/target/release/gamma build orphan.gamma orphan.ts
if node_modules/.bin/tsc --noEmit --strict --target ES2023 --module NodeNext --types node \
    --skipLibCheck --allowImportingTsExtensions orphan.ts > orphan.log; then exit 1; fi
grep 'PayoutFlowStateV1' orphan.log
grep 'migrateV1ToV2' orphan.log
```

</details>
