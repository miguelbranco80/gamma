# One decision table for two programs

13 December 2026 · [Source and design](../03-designs/decision-core.md) · [Reproduce](#reproduce) · [Complete TLA+ modules](decision-models.md)

**An acknowledgment disappeared from the running model. The initial checks all passed.** Comparing reachable transitions exposed the missing behavior. A separate SQLite test then showed how a perfectly current generation number can settle the wrong batch.

I wrote a small experimental compiler for the two [bounded machines](../03-designs/decision-core.md#what-ran). It builds typed JSON rules with input parameters, conditions, local calculations, updates and ordered outputs. The interpreter loads the JSON. The TLA+ exporter consumes the same rules in memory. The policy files are written separately. This is a disposable Python experiment. No changes to the Gamma compiler, runner or CI.

## Did the two backends agree?

| Program | Reachable states | Distinct directed edges | State differences | Edge differences |
|---|---:|---:|---:|---:|
| Payout | 867 | 1,450 | 0 | 0 |
| Writer | 1,255 | 9,076 | 0 | 0 |

I enumerated the interpreter's enabled inputs at each reachable state. I decoded TLC's actual DOT graph and compared both sets of states and pairs of endpoints, including the last accepted input and ordered output sequence in each destination. No synthetic stuttering edges were added. Two arcs with the same endpoints count once. Comparing counts alone would miss swapped answers. TLC uses fingerprints. These results are finite evidence and the two backends share a parser and lowering.

**Payout** starts with one authorized operation, key 41, amount 100, up to five attempts and a clock from 0 to 7. One tick is the retry delay. We can stall between reservation and issue. Reply identities range from 1 to 6, including unmatched inputs. Loss of a reply leads to lookup. A fifth uncertain attempt still gets a lookup. A stopped payment emits a review command or a paid response. No check of bank acceptance, actual review ownership, approval admission or provider deduplication is implied.

**Writer** starts with two unused slots, one per independent session. Both run the same storage operation. Each has five caller positions, two writes, a cumulative prefix of 0–2, a final rejection bit and one possible replacement of its watcher. We include generations 1–6. Cancel asks for a stop and keeps the job until final evidence. We assume a later authoritative report resolves the original operation. An older or regressive report is disabled. The interpreter returns no decision for disabled inputs. A deployment still has to distinguish harmless duplicates, conflicting evidence requiring investigation and missing handlers.

**Progress** uses weak fairness of `Next` and explicit eventual closure. Deadlock reporting is disabled because terminal states can have no successors. On these finite examples useful activity cannot continue forever without progress. This includes a strong environment assumption that both batches are eventually admitted and delivered a final report. The result cannot be extrapolated to a stream of fresh work, perpetual crashes or an unresponsive storage service.

## What broke

| Change in an isolated copy | Observation |
|---|---|
| Remove the correlation declaration, omit job accounting, call an unauthorized interface, overwrite an owner, mix types, use an unsupported function or write a slot twice | The small compiler rejected all seven. An additional overlapping pair of guards failed on a concrete input at execution. |
| Issue at equality, change the key, duplicate the call, permit six attempts or stop at two | All five compiled. The independent payout checks failed in TLC. |
| Swap the owners, publish a held edit after rejection, blame the leading held edit or allow regressive final evidence | All four compiled. The Writer action property failed in TLC. |
| Remove the common compiler's generation check from `Lost` or `Closed` | The independent policy caught both. An old timeout for attempt one could trigger lookup of attempt two. |
| Require the final count to be strictly greater than progress already recorded | TLC found a Writer that had received both receipts and could never close. Checking required inputs caught it earlier. |
| Disable timely bank acknowledgments or suppress one-receipt progress updates | Safety and eventual completion both passed. Checking the required inputs failed. |
| Disconnect just the acknowledgment from the exporter's `Next` | Checking the isolated named action still passed. The altered graph lost 78 states and 177 edges. Checking acceptance by `Next` failed. |

The critical distinction is between an action that could run in isolation and an input the **actual next-step relation** admits. With normal inputs, success must be possible even when timeouts could provide a legal way out. This check covers availability. Fair delivery and eventual success on healthy schedules require additional arguments.

```tla
Can(e) == ENABLED (Next /\ input' = e)
AcceptsAck == payment = "Sent" => Can(<<"Ack", attempts>>)
```

For Writer, the independently enumerated outcomes specify all six combinations of prefix and final rejection. The policy also checks that a change to one slot leaves the other alone. It can detect a bad command in the modeled output. It cannot see a router changing the input before the model sees it.

## What the source translation can miss

I compiled a [settlement loop](../03-designs/decision-core.md#a-settlement-loop-that-ran) and [the classification function](../03-designs/decision-core.md#what-classify-means) from the design document. I used the explicit machines as controls. For each program, the compiled source and the explicit form produced identical reachable state and edge sets. I also compared the interpreter with TLC on both translated forms.

**Scope of the translation.** The task parser accepts a loop with two specific bank waits in order, early returns, a test and a sleep. It emits the reply, lookup, branch and wake handlers. It imports the data declarations, clock, reservation, issue and expiry rules from the explicit payment library. Adding an arbitrary local across a wait is rejected. The Writer parser handles the pure function's part loop, branches, stop flag and result construction. It evaluates each possible report for the fixed batch and generates decision trees for the answer fields. It reuses the explicit machine up to and including the final prefix update. Neither translator accepts the entire proposed application language.

- Changing the task's delay to two ticks violated the independent action property.
- Letting a held edit publish after a confirmed write whose enclosing call rejected also violated the action property.
- Letting a read through after failure produced **identical specialized machine source**. The fixed shape H R S H S never puts a read after a stored write.

I therefore ran the function on every string of length 0–7 over H (held), R (read), S (stored), every cumulative receipt count through the number of S positions, and both values of the rejection bit. This includes synthetic reports such as a rejected empty call. A separate positional oracle finds the first failure and the set of confirmed positions. It assigns the outcome at each position directly, without running the implementation's stop loop.

| Classifier | Disagreements in 20,776 inputs |
|---|---:|
| Original | 0 |
| Continue after a confirmed write with an error | 6,861 |
| Allow a read after failure | 11,655 |

The smallest missed shape is S R with no receipts. After the refused write, the next caller should be blocked. The faulty code returned a read result. Adding this case to the data test catches it without multiplying the concurrent state graph. A separate data test still leaves the mapping from receipt bytes to classifier input to verify.

## What happened outside the model

The SQLite experiment uses the same JSON interpreter with a separate file-backed store. It persists the state, immutable bindings, consumed input IDs and ordered output rows. Before each ordinary submission the harness attempts a transaction, rolls it back, compares the saved state and output log, and then submits the input again. After a successful commit it opens another connection and delivers the same input ID. It checks that the duplicate changes nothing. The process stays alive throughout.

I upgraded snapshots from a flat record to a wrapped record while both batches were outstanding. I varied completion order, which batch was cancelled, and six possible final reports for each batch. That gives 2 × 2 × 6 × 6 = 144 schedules per version. Progress of one was delivered for every nonempty final prefix. Both watchers were replaced. Stale finals were replayed. The observer compared output rows in actual commit order against the original batch assignments.

| Version | Wrong association or missing answer | Different set of caller inboxes, preserving duplicates | At least one answer missing |
|---|---:|---:|---:|
| Original | 0/144 | 0/144 | 0/144 |
| Exchange owners during migration | 144/144 | 112/144 | 0/144 |
| Exchange recipients while encoding responses | 144/144 | 112/144 | 0/144 |
| Route each current completion to the other slot | 144/144 | 112/144 | 64/144 |

In 32 cases, comparing only what each caller received missed the substitution because the answers happened to match. In the routing fault, a report for the wrong slot sometimes fell behind the other slot's confirmed prefix. The check refused it, leaving someone waiting. A separate larger run used 16 concurrent slots with mixed cancellations, one upgrade, watcher replacement and reverse completion order. That case ran in SQLite only.

**The strongest counterexample.** Admit batches A and B. Replace only A's watcher, advancing A to generation 2. A late final for A at generation 1 is routed to B. B still expects generation 1 and accepts it. The wrong session finishes. The generation comparison in the model is correct relative to the input it received. The missing check crosses the boundary.

The payout control also survived compilation and TLC. After the first reply was lost a faulty serializer changed only the second stored payment key. The database carried keys 41 and 42 instead of 41 twice. A one-posting-per-key policy would allow two postings. No real bank was called.

I tried three checks inside the transaction. Compare the routed event against an independently retained delivery, compare the proposed owner association against the previous record during this representation-only upgrade and decode the persisted commands before committing. **All five injected boundary faults were blocked** on targeted witnesses. The same inputs were retried after removing the faults. The obsolete event stayed ignored. The normal control completed. This assumes an accurate original envelope and reliable old bindings. The test retains the original input in memory and does no cryptography. It cannot detect a forgery or shared corruption before both copies were made.

## Limits of the compiler

The machine blocks form a test language. Event signatures, authority and a choice of correlation field are fixed by the two fixtures. Expressions use a restricted Python syntax tree, with a small whitelist of total operators on the tested inputs. State updates are simultaneous. A move writes a new owner location and adds a source-state guard. An indexed update leaves the other entry alone. A finish closes a slot and requires an output. A real checker must also bind that output to the correct authorized evidence and recipient. A terminal string alone cannot establish this. The code is for these trusted fixtures only. It does not accept full Gamma, infer which locals survive `await`, infer bounds or prove that every possible source program has a sound export.

## Reproduce

Run this from the repository root with Python 3.9+, SQLite, Java 21 and `tools/tla2tools.jar` or set `TLC_JAR` to an absolute jar path. This run used Python 3.9.6 and TLC revision `ee917f6`. Keep assertions enabled. TLC failures in the mutation runs are expected and checked. A different DOT output format may need a decoder change.

```bash
bash -eu <<'RUN'
export TLC_JAR=${TLC_JAR:-"$PWD/tools/tla2tools.jar"}
work=$(mktemp -d)
echo "$work"
cp 04-bench/decision-models.md "$work/models.md"
python3 - "$work" <<'PY'
import sys,re,pathlib
root=pathlib.Path(sys.argv[1])
s=pathlib.Path("03-designs/decision-core.md").read_text()
for name in ("Payout","Writer"):
    block=re.search(r"^```gamma\n(machine "+name+r"\n.*?)^```$",s,re.M|re.S)
    (root/(name+".g")).write_text(block[1])
for name,head in [("settle","task settle"),("classify","fn classify")]:
    block=re.search(r"^```gamma\n("+head+r".*?)^```$",s,re.M|re.S)
    (root/(name+".g")).write_text(block[1])
doc=pathlib.Path("04-bench/decision-core.md").read_text()
for name,src in re.findall(r"^#### File ([\w.]+)\n\n```\w+\n(.*?)^```$",doc,re.M|re.S):
    (root/name).write_text(src)
PY
cd "$work"
python3 trial.py
python3 storage.py
python3 surface.py
python3 - <<'PY'
from pathlib import Path
import json,re
page=Path("models.md").read_text()
for name,event in [("Payout","Lost"),("Writer","Receipt")]:
    folder=Path("From"+name)
    table=json.loads((folder/"decisions.json").read_text())
    section=page.split("\n## "+name+"\n")[1].split("\n## ")[0]
    rule=re.search(r"```json\n(.*?)\n```",section,re.S)[1]
    assert json.loads(rule)==next(r for r in table["rules"] if r["event"]==event)
    assert (folder/(name+".tla")).read_text() in section
    assert (folder/(name+".cfg")).read_text() in page
print("both published rules and complete modules match")
PY
RUN
```

In the printed temporary directory, inspect `Payout/decisions.json`, `Payout/Payout.tla`, `Writer/decisions.json`, `Writer/Writer.tla`, both `graph.dot` files and the individual `result.log` files. The SQLite test removes its own temporary database when finished. Compare `FromPayout/expanded.g` and `FromWriter/expanded.g` with `Payout.g` and `Writer.g`, then inspect the corresponding TLA+ actions.

<details>
<summary>Experimental compiler, policies, graph comparison and fault harness</summary>

### Sources

#### File core.py

```python
import ast, collections, copy, itertools, json, operator, re
from pathlib import Path

# A finite library and its test environment. Fields in an event are positional.
N,S,B = "Nat","Text","Bool"
domains = {"g":range(1,7), "b":range(1,3), "n":range(3), "rejected":[False,True]}
events = {
 "Payout":{"Tick":"","Reserve":"","Issue":"","Ack":"g","Lost":"g","Found":"g",
           "Unknown":"g","Wake":"","Expire":""},
 "Writer":{"Admit":"b","Receipt":"b g n","Cancel":"b","Recover":"b","Closed":"b g n rejected"}}
allowed = {"Payout":{"Pay":[N]*4,"Lookup":[N,N],"Review":[N],"Paid":[N]},
           "Writer":{"Write":[N,N],"Stop":[N,N],"Watch":[N,N],"Answers":[N]+[S]*5}}
ops = {ast.Add:("+",operator.add),ast.Eq:("=",operator.eq),ast.NotEq:("#",operator.ne),
       ast.Gt:(">",operator.gt),ast.GtE:(">=",operator.ge),ast.Lt:("<",operator.lt),
       ast.LtE:("<=",operator.le),ast.And:("/\\",all),ast.Or:("\\/",any)}
def check(ok,why):
    if not ok: raise ValueError(why)
def kind(v):
    if type(v)==list and v and len(set(map(kind,v)))==1: return ("vector",kind(v[0]))
    if type(v)==bool: return B
    if type(v)==str and re.fullmatch(r"\w+",v): return S
    if type(v)==int and v>=0: return N
    raise ValueError(v)
def lit(v): return ("lit",kind(v),v)
def ref(x,env):
    check(x in env,"unknown "+x)
    return ("ref",env[x],x)
def expression(x,env):
    e=lambda a:expression(a,env)
    if isinstance(x,str): return e(ast.parse(x,mode="eval").body)
    if isinstance(x,ast.Constant): return lit(x.value)
    if isinstance(x,ast.Name): return ref(x.id,env)
    if isinstance(x,ast.Subscript):
        check(isinstance(x.slice,ast.Name) and x.slice.id=="b","only slot b")
        a=e(x.value)
        check(a[1][0]=="vector","index")
        return ("get",a[1][1],a,e(x.slice))
    if isinstance(x,ast.IfExp):
        a,u,v=e(x.test),e(x.body),e(x.orelse)
        check(a[1]==B and u[1]==v[1],"condition")
        return ("if",u[1],a,u,v)
    if isinstance(x,ast.UnaryOp) and isinstance(x.op,ast.Not):
        a=e(x.operand)
        check(a[1]==B,"not")
        return ("not",B,a)
    if isinstance(x,ast.BoolOp):
        args=list(map(e,x.values))
        check(all(a[1]==B for a in args),"bool")
        return (type(x.op).__name__,B,*args)
    if isinstance(x,ast.Compare) and len(x.ops)==1:
        a,op,b=e(x.left),type(x.ops[0]),e(x.comparators[0])
    elif isinstance(x,ast.BinOp): a,op,b=e(x.left),type(x.op),e(x.right)
    else: raise ValueError("unsupported expression")
    check(op in ops and a[1]==b[1] and (op in [ast.Eq,ast.NotEq] or a[1]==N),"operator")
    return (op.__name__,N if op==ast.Add else B,a,b)

def load(text):
    lines=iter(x.strip() for x in text.splitlines() if x.strip())
    name=next(lines).split()[1]
    const,initial,env,rules={},{},{},[]
    owned=match=None
    for line in lines:
        if line.startswith("correlate g with "):
            check(match is None and not rules,"one correlation before handlers")
            match=line.split(" with ")[1]
            check(match==("generation[b]" if name=="Writer" else "attempts"),"correlation schema")
            continue
        if not line.startswith("on "):
            mode,x,_,rhs=line.split(" ",3)
            check(mode in ("owned","let","var") and x not in env,"declaration")
            v=ast.literal_eval(rhs)
            if mode=="owned":
                check(owned is None,"one owner table")
                owned=x
            (const if mode=="let" else initial)[x]=v
            env[x]=kind(v)
            if type(v)==list: check(len(v)==len(domains["b"]),"table size")
            continue
        event,params,guard=re.fullmatch(r"on (\w+)(?:\(([^)]*)\))?(?: when (.*))? \{",line).groups()
        params=(params or "").replace(","," ").split()
        check(params==events[name][event].split(),"event shape")
        local=dict(env,**{x:kind(domains[x][0]) for x in params})
        guards=[] if not guard else [expression(guard,local)]
        if "g" in params:
            check(match is not None,"missing correlation")
            guards.insert(0,expression("g == "+match,local))
        check(all(g[1]==B for g in guards),"guard")
        lets,writes,outputs={},{},[]
        disposition=None
        expected=owned+("[b]" if "b" in params else "")
        for s in lines:
            if s=="}": break
            if s.startswith(("move ","keep ","finish ")):
                mode,slot,states,dest=re.fullmatch(
                    r"(move|keep|finish) (\w+(?:\[b\])?) (?:from|in) (\w+(?: or \w+)*)(?: to (\w+))?",s).groups()
                check(not disposition and slot==expected and (mode=="move")==bool(dest),"ownership")
                check("Closed" not in states and dest!="Closed","terminal")
                disposition=mode
                guards.insert(0,expression(" or ".join(f'{slot} == "{v}"' for v in states.split(" or ")),local))
                if mode!="keep": writes[owned]=("b" if "b" in params else None,lit(dest or "Closed"))
            elif s.startswith("emit "):
                x=ast.parse(s[5:],mode="eval").body
                check(isinstance(x,ast.Call) and not x.keywords,"command")
                args=[expression(a,local) for a in x.args]
                tag=x.func.id
                check([a[1] for a in args]==allowed[name].get(tag),"permission/signature")
                outputs.append((tag,args))
            elif s.startswith("let "):
                x,rhs=s[4:].split(" = ")
                check(x not in local,"binding")
                lets[x]=expression(rhs,local)
                local[x]=lets[x][1]
            else:
                lhs,rhs=s.split(" = ")
                x,j=re.fullmatch(r"(\w+)(?:\[(b)\])?",lhs).groups()
                check(x in initial and x!=owned and x not in writes,"illegal write")
                a=expression(rhs,local)
                check(expression(lhs,local)[1]==a[1] and (j or type(initial[x])!=list),"write type")
                writes[x]=(j,a)
        else: raise ValueError("unterminated rule")
        if event=="Tick": check(not disposition and not outputs and set(writes)=={"now"},"clock")
        else: check(disposition and (disposition!="finish" or outputs),"unaccounted owner")
        rules.append(dict(event=event,args=params,guards=guards,lets=lets,writes=writes,outputs=outputs))
    return dict(name=name,const=const,state=initial,rules=rules)

def value(x,env):
    op,t,*a=x
    if op=="lit": return a[0]
    if op=="ref": return env[a[0]]
    v=[value(y,env) for y in a]
    if op=="get": return v[0][v[1]-1]
    if op=="if": return v[1] if v[0] else v[2]
    if op=="not": return not v[0]
    f=ops[getattr(ast,op)][1]
    return f(v) if op in ("And","Or") else f(*v)

def step(core,state,event):
    name,*args=event
    ps=events[core["name"]][name].split()
    check(len(args)==len(ps) and all(kind(v)==kind(domains[k][0]) and v in domains[k]
          for k,v in zip(ps,args)),"domain")
    env={**core["const"],**state,**dict(zip(ps,args))}
    enabled=[r for r in core["rules"] if r["event"]==name and all(value(x,env) for x in r["guards"])]
    check(len(enabled)<=1,"ambiguous input")
    if not enabled: return None
    r=enabled[0]
    for k,x in r["lets"].items(): env[k]=value(x,env)
    new=copy.deepcopy(state)
    for k,(j,x) in r["writes"].items():
        if j: new[k][env[j]-1]=value(x,env)
        else: new[k]=value(x,env)
    out=[[tag]+[value(x,env) for x in args] for tag,args in r["outputs"]]
    return new,out

def show(v):
    if type(v)==list: return "<<"+", ".join(map(show,v))+">>"
    if type(v)==bool: return str(v).upper()
    return json.dumps(v)
def tla(x):
    op,t,*a=x
    if op=="lit": return show(a[0])
    if op=="ref": return a[0]
    v=list(map(tla,a))
    if op=="get": return v[0]+"["+v[1]+"]"
    if op=="if": return "(IF %s THEN %s ELSE %s)"%tuple(v)
    if op=="not": return "~"+v[0]
    return "("+(" "+ops[getattr(ast,op)][0]+" ").join(v)+")"

def model(core):
    name=core["name"]
    vs=list(core["state"])+["input","out"]
    lines=["---- MODULE "+name+" ----","EXTENDS Naturals, Sequences","VARIABLES "+", ".join(vs),
           "vars == <<"+", ".join(vs)+">>"]
    lines.extend(k+" == "+show(v) for k,v in core["const"].items())
    lines+=["Init =="]+["    /\\ "+k+" = "+show(v) for k,v in dict(core["state"],input=["Init"],out=[]).items()]
    acts=[]
    numbers=collections.Counter()
    for r in core["rules"]:
        ps=r["args"]
        numbers[r["event"]]+=1
        suffix=str(numbers[r["event"]]) if numbers[r["event"]]>1 else ""
        action=r["event"]+suffix+("("+", ".join(ps)+")" if ps else "")
        quant="\\E "+", ".join(k+" \\in {"+", ".join(map(show,domains[k]))+"}" for k in ps)+" : " if ps else ""
        acts.append(quant+action)
        lines+=["",action+" =="]
        if r["lets"]:
            lines+=["    LET "+k+" == "+tla(x)+" IN" for k,x in r["lets"].items()]
        body=list(map(tla,r["guards"]))
        for k,(j,x) in r["writes"].items():
            rhs=tla(x)
            if j: rhs="["+k+" EXCEPT !["+j+"] = "+rhs+"]"
            body.append(k+"' = "+rhs)
        body.append("input' = <<"+", ".join([show(r["event"])]+ps)+">>")
        body.append("out' = <<"+", ".join("<<"+", ".join([show(tag)]+list(map(tla,xs)))+">>"
                   for tag,xs in r["outputs"])+">>")
        fixed=[x for x in core["state"] if x not in r["writes"]]
        if fixed: body.append("UNCHANGED <<"+", ".join(fixed)+">>")
        lines+=["    /\\ "+s for s in body]
    lines+=["","Next =="]+["    \\/ "+s for s in acts]
    lines+=["Spec == Init /\\ [][Next]_vars /\\ WF_vars(Next)"]
    return "\n".join(lines)+"\n"
```

#### File Payout.policy

```tla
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
====
```

#### File Payout.named

```tla
Admits == /\ (payment = "Sent" => ENABLED Ack(attempts))
          /\ (payment = "Queued" /\ now < 7 => ENABLED Issue)
          /\ (payment = "Ready" /\ now < 7 => ENABLED Reserve)
          /\ (payment = "Sleeping" /\ wake <= now /\ now < 7 => ENABLED Wake)
          /\ (payment = "Looking" => ENABLED Found(attempts) /\ ENABLED (Unknown(attempts) \/ Unknown2(attempts)))
```

#### File Payout.required

```tla
Can(e) == ENABLED (Next /\ input' = e)
Admits ==
    /\ (payment = "Sent" => Can(<<"Ack", attempts>>) /\ Can(<<"Lost", attempts>>))
    /\ (payment = "Queued" /\ now < 7 => Can(<<"Issue">>))
    /\ (payment = "Ready" /\ now < 7 => Can(<<"Reserve">>))
    /\ (payment = "Sleeping" /\ wake <= now /\ now < 7 => Can(<<"Wake">>))
    /\ (payment = "Looking" => Can(<<"Found", attempts>>) /\ Can(<<"Unknown", attempts>>))
    /\ (now < 7 => Can(<<"Tick">>))
    /\ (payment \in {"Sleeping", "Ready", "Queued"} /\ now = 7 => Can(<<"Expire">>))
```

#### File Writer.policy

```tla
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
====
```

#### File Writer.required

```tla
Can(e) == ENABLED (Next /\ input' = e)
Admits == \A b \in 1..2 :
    /\ (job[b] = "Idle" => Can(<<"Admit", b>>))
    /\ (job[b] = "Writing" => Can(<<"Cancel", b>>))
    /\ ((job[b] \in {"Writing", "Draining"}) =>
        /\ (generation[b] = 1 => Can(<<"Recover", b>>))
        /\ (\A k \in (prefix[b]+1)..2 : Can(<<"Receipt", b, generation[b], k>>))
        /\ (\A k \in prefix[b]..2, r \in BOOLEAN : Can(<<"Closed", b, generation[b], k, r>>)))
```

#### File graphs.py

```python
from core import *
def freeze(s): return json.dumps(s,sort_keys=True)
def interpreter(c):
    actions=[]
    for tag,params in events[c["name"]].items():
        for args in itertools.product(*(domains[k] for k in params.split())):
            actions.append([tag,*args])
    start=dict(c["state"],input=["Init"],out=[])
    states,edges,stack={freeze(start)},set(),[start]
    cache={}
    while stack:
        x=stack.pop()
        s={k:x[k] for k in c["state"]}
        if freeze(s) not in cache:
            targets=[]
            for event in actions:
                r=step(c,s,event)
                if r:
                    nxt,cmd=r
                    targets.append(dict(nxt,input=event,out=cmd))
            cache[freeze(s)]=targets
        for y in cache[freeze(s)]:
            f=freeze(y)
            if f not in states: stack.append(y)
            states.add(f)
            edges.add((freeze(x),f))
    return states,edges

def tlc_graph(d):
    nodes,edges={},set()
    for line in (Path(d)/"graph.dot").read_text().splitlines():
        edge=re.match(r"(-?\d+) -> (-?\d+)",line)
        if edge:
            edges.add(edge.groups())
            continue
        node=re.match(r'(-?\d+) \[label=("(?:[^"\\]|\\.)*")',line)
        if node:
            label=json.loads(node[2]).replace("\n"," ")
            obj={}
            for pair in label.split("/\\")[1:]:
                k,v=pair.strip().split(" = ",1)
                obj[k]=json.loads(v.replace("<<","[").replace(">>","]").replace("TRUE","true").replace("FALSE","false"))
            nodes[node[1]]=freeze(obj)
    return set(nodes.values()),{(nodes[a],nodes[b]) for a,b in edges}
def compare(c,d):
    i,j=interpreter(c)
    t,u=tlc_graph(d)
    print(d,"graph",len(i),len(j),"state/edge symmetric differences",len(i^t),len(j^u))
    return i==t and j==u
```

#### File runone.py

```python
from core import *
import subprocess,os,core as coremod
def build(name,text,folder,mutate=lambda s:s,required=True):
    d=Path(folder).resolve()
    d.mkdir(exist_ok=True)
    c=coremod.load(text)
    (d/'decisions.json').write_text(json.dumps(c,indent=2))
    (d/(name+".tla")).write_text(mutate(model(c))+"\n"+Path(name+".policy").read_text())
    (d/(name+".cfg")).write_text("SPECIFICATION Spec\nCHECK_DEADLOCK FALSE\nINVARIANT Safe\nPROPERTY Correct\nPROPERTY Live\n")
    if required:
        path=d/(name+".tla")
        path.write_text(path.read_text().replace("====",Path(name+(".named" if required=="named" else ".required")).read_text()+"===="))
        with (d/(name+".cfg")).open("a") as f: print("INVARIANT Admits",file=f)
    return json.loads((d/"decisions.json").read_text())
def tlc(name,folder,dump=False):
    args=["java","-XX:+UseParallelGC","-Xmx1g","-cp",os.environ["TLC_JAR"],"tlc2.TLC",
          "-workers","1","-cleanup","-fp","0"]
    if dump: args+=["-dump","dot","graph.dot"]
    p=subprocess.run(args+[name],cwd=folder,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
    (Path(folder)/"result.log").write_text(p.stdout)
    print(folder, p.returncode, [x for x in p.stdout.splitlines() if 'distinct states found' in x or 'Error:' in x][-4:],flush=True)
    return p
```

#### File trial.py

```python
from graphs import *
from runone import build,tlc,coremod
P,W="Payout","Writer"
pay=Path(P+".g").read_text()
writer=Path(W+".g").read_text()

def change(s,a,b):
    assert s.count(a)==1,(a,s.count(a))
    return s.replace(a,b)
def test(label,n,src,result,full=True,edit=lambda s:s,graph=False):
    c=build(n,src,label,edit,full)
    p=tlc(n,label,graph)
    if result=="green":
        assert p.returncode==0 and "No error" in p.stdout,label
    else:
        assert p.returncode and result in p.stdout,(label,p.stdout[-1000:])
    if graph: assert compare(c,label)==(label in (P,W))
    return c

for n,src in [(P,pay),(W,writer)]: test(n,n,src,"green",graph=True)
for s,a,b in [
    (pay,'correlate g with attempts',''),
    (writer,'keep job[b] in Writing or Draining\n    prefix','prefix'),
    (writer,'emit Watch(b, generation[b] + 1)','emit Lookup(b, generation[b] + 1)'),
    (pay,'attempts = attempts + 1','payment = "Free"'),
    (pay,'attempts = attempts + 1','attempts = "6"'),
    (pay,'emit Paid(key)\n}\non Lost','emit Paid(fetch(key))\n}\non Lost'),
    (pay,'attempts = attempts + 1','attempts = attempts + 1\n    attempts = attempts + 2')]:
    try: load(change(s,a,b))
    except ValueError as e: print('reject',e)
    else: raise AssertionError(a)

action="Action property Correct is violated"
safety="Invariant Safe is violated"
admits="Invariant Admits is violated"
for label,n,a,b,why in [
    ("Late",P,"Issue when now <","Issue when now <=",action),
    ("WrongKey",P,"Pay(key,","Pay(key + 1,",action),
    ("TwoSends",P,"emit Pay(key, amount, attempts, now)","emit Pay(key, amount, attempts, now)\n    emit Pay(key, amount, attempts, now)",action),
    ("Six",P,"limit = 5","limit = 6",safety),
    ("Short",P,"limit = 5","limit = 2",action),
    ("Owner",W,"[11, 22]","[22, 11]",action),
    ("Publish",W,"n >= 1 and not rejected","n >= 1",action),
    ("Blame",W,'"Published", "Read", first','"Refused", "Read", first',action),
    ("Regress",W,"n >= prefix[b]","n >= 0",action)]:
    test(label,n,change(pay if n==P else writer,a,b),why)

for label,n,edited in [
    ("NoAck",P,change(pay,"on Ack(g) {","on Ack(g) when now > cutoff {")),
    ("NoPartial",W,change(writer,"when n > prefix[b]","when n > prefix[b] and n == 2"))]:
    test(label+"Before",n,edited,"green",False)
    test(label,n,edited,admits)
stalled=change(writer,"when n >= prefix[b]","when n > prefix[b]")
test("Stall",W,stalled,"Temporal property Live was violated",False)
test("StallEarly",W,stalled,admits)
def drop(s): return change(s,"    \\/ \\E g \\in {1, 2, 3, 4, 5, 6} : Ack(g)\n","")
test("Dropped",P,pay,"green","named",drop,graph=True)
test("Required",P,pay,admits,True,drop)

# Corrupt the common lowering. Both backends see exactly the same missing fence.
original=coremod.load
def broken(text):
    c=original(text)
    for rule in c["rules"]:
        if rule["event"] in ("Closed","Lost"):
            del rule["guards"][1]
    return c
coremod.load=broken
for n,source in [(P,pay),(W,writer)]:
    test(n+"NoFence",n,source,action)
coremod.load=original

# A repeated timeout for attempt one just after the second call was issued.
c=load(pay)
s=c["state"]
for event in [["Reserve"],["Issue"],["Lost",1],["Unknown",1],["Tick"],["Wake"],["Reserve"],["Issue"]]:
    s,cmd=step(c,s,event)
assert step(c,s,["Lost",1]) is None
assert step(broken(pay),s,["Lost",1])[1]==[["Lookup",41,2]]
assert step(c,s,["Lost",2])[1]==[["Lookup",41,2]]

bad=load(change(pay,"when (attempts >= limit or now + 1 >= cutoff)","when attempts >= 1"))
looking,_=step(c,s,["Lost",2])
try: step(bad,looking,["Unknown",2])
except ValueError as e: assert str(e)=="ambiguous input"
else: raise AssertionError("overlapping rules")
print("stale timeout ignored, overlapping decisions rejected")
```

#### File storage.py

```python
from core import *
import tempfile,sqlite3
from contextlib import closing
from collections import Counter
P,W=[json.loads(Path(n+"/decisions.json").read_text()) for n in ("Payout","Writer")]
class Blocked(Exception): pass
class Store:
    protect=False
    def __init__(self,root,c,fault=""):
        self.core,self.fault=c,fault
        self.path=root+"/probe.db"
        with closing(self.connect()) as db, db:
            db.executescript("""DROP TABLE IF EXISTS instance; DROP TABLE IF EXISTS consumed;
                DROP TABLE IF EXISTS effects;
                CREATE TABLE instance(schema INTEGER, snapshot TEXT, bindings TEXT);
                CREATE TABLE consumed(id INTEGER PRIMARY KEY);
                CREATE TABLE effects(seq INTEGER PRIMARY KEY, id INTEGER, pos INTEGER, payload TEXT, UNIQUE(id,pos));""")
            db.execute("INSERT INTO instance VALUES(1,?,?)",(json.dumps(c['state']),json.dumps(c['const'])))
    def connect(self): return sqlite3.connect(self.path)
    def read(self):
        with closing(self.connect()) as db:
            return db.execute("SELECT * FROM instance").fetchone(),db.execute(
                "SELECT id,pos,payload FROM effects ORDER BY seq").fetchall()
    def upgrade(self):
        with closing(self.connect()) as db,db:
            db.execute("BEGIN IMMEDIATE")
            v,s,raw=db.execute("SELECT * FROM instance").fetchone()
            bindings=json.loads(raw)
            assert v==1
            if self.fault=="swap": bindings["owners"].reverse()
            if self.protect and bindings!=json.loads(raw): raise Blocked("bindings")
            db.execute("UPDATE instance SET schema=2,snapshot=?,bindings=?",
                       (json.dumps({"frame":json.loads(s)}),json.dumps(bindings)))
    def apply(self,i,event,abort=False):
        with closing(self.connect()) as db,db:
            db.execute("BEGIN IMMEDIATE")
            v,s,raw=db.execute("SELECT * FROM instance").fetchone()
            if db.execute("SELECT 1 FROM consumed WHERE id=?",(i,)).fetchone(): return "duplicate"
            state=json.loads(s)
            if v==2: state=state["frame"]
            # Original event models a separately authenticated delivery before routing.
            envelope=tuple(event)
            if event[0]=="Closed" and (self.fault=="stale" or (self.fault=="route" and event[2]==2)): event=["Closed",3-event[1],*event[2:]]
            if self.protect and tuple(event)!=envelope: raise Blocked("delivery")
            r=step(dict(self.core,const=json.loads(raw)),state,event)
            if r is None: return "ignored"
            new,out=r
            db.execute("INSERT INTO consumed VALUES(?)",(i,))
            db.execute("UPDATE instance SET snapshot=?",(json.dumps(new if v==1 else {"frame":new}),))
            proposed=copy.deepcopy(out)
            for pos,cmd in enumerate(out):
                if self.fault=="money" and cmd[0]=="Pay" and cmd[3]==2: cmd[1]=42
                if self.fault=="decode" and cmd[0]=="Answers": cmd[1]=33-cmd[1]
                db.execute("INSERT INTO effects(id,pos,payload) VALUES(?,?,?)",(i,pos,json.dumps(cmd)))
            if self.protect:
                readback=[json.loads(x[0]) for x in db.execute("SELECT payload FROM effects WHERE id=? ORDER BY pos",(i,))]
                if proposed!=readback: raise Blocked("encoding")
            if abort: db.rollback()
            return "accepted"
def submit(db,i,event):
    before=db.read()
    r=db.apply(i,event,True)
    assert db.read()==before
    assert db.apply(i,event)==r
    after=db.read()
    if r=="accepted":
        assert db.apply(i,event)=="duplicate" and db.read()==after
    else: assert after==before
    return r
def effects(db): return [json.loads(x[2]) for x in db.read()[1]]

# Independently specified table. First three entries reflect storage refusal,
# final three its rejected outcome, with or without confirmed writes.
table=[
    ["Refused","Blocked","Blocked"],["Stored","Published","Refused"],["Stored","Published","Stored"],
    ["Refused","Blocked","Blocked"],["StoredError","Blocked","Blocked"],["StoredError","Blocked","StoredError"]]
def answer(b,k,r): return ["Answers",b*11,"Published","Read",*table[k+3*int(r)]]

def overlap(root,fault):
    stats=Counter()
    for order,stop,x,y in itertools.product([(1,2),(2,1)],[1,2],range(6),range(6)):
        db=Store(root,W,fault)
        cases={1:(x%3,x>=3),2:(y%3,y>=3)}
        for i,b in enumerate([1,2],1):
            assert submit(db,i,["Admit",b])=="accepted"
            if cases[b][0]:
                assert submit(db,i+10,["Receipt",b,1,1])=="accepted"
        assert submit(db,13,["Cancel",stop])=="accepted"
        db.upgrade()
        bindings=json.loads(db.read()[0][2])
        stats["binding_drift"]+=bindings["owners"]!=[11,22]
        for b in [1,2]:
            assert submit(db,20+b,["Recover",b])=="accepted"
            assert submit(db,30+b,["Closed",b,1,2,False])=="ignored"
        for i,b in enumerate(order):
            submit(db,40+i,["Closed",b,2,*cases[b]])
        seen=effects(db)
        assert seen[:5]==[["Write",1,1],["Write",2,1],["Stop",stop,1],["Watch",1,2],["Watch",2,2]]
        answers=seen[5:]
        expected=[answer(b,*cases[b]) for b in order]
        stats["runs"]+=1
        stats["wrong_batch"]+=answers!=expected
        stats["wrong_inbox"]+=sorted(answers)!=sorted(expected)
        stats["missing"]+=len(answers)<2
    print(fault or "normal",dict(stats))
    return stats

def payout(root,fault):
    db=Store(root,P,fault)
    script=[["Reserve"],["Issue"],["Lost",1],["Unknown",1],["Tick"],["Wake"],
            ["Reserve"],["Issue"],["Lost",1],["Ack",2]]
    for i,e in enumerate(script):
        if i==4: db.upgrade()
        assert submit(db,i,e)==("ignored" if i==8 else "accepted")
    seen=effects(db)
    assert seen[0]==["Pay",41,100,1,0] and seen[1]==["Lookup",41,1] and seen[3]==["Paid",41]
    # A fake bank posts once per distinct key. Only inspect the persisted commands.
    return [x[1] for x in seen if x[0]=="Pay"]

def wider(root):
    # More slots using the same decisions. No TLC claim for this larger case.
    n=16
    c=copy.deepcopy(W)
    c["const"]["owners"]=[11*b for b in range(1,n+1)]
    for k in c["state"]: c["state"][k]=c["state"][k][:1]*n
    old=domains["b"]
    domains["b"]=range(1,n+1)
    try:
        db=Store(root,c)
        for b in domains["b"]:
            assert submit(db,b,["Admit",b])=="accepted"
            if b%3: assert submit(db,100+b,["Receipt",b,1,1])=="accepted"
            if b%2: assert submit(db,200+b,["Cancel",b])=="accepted"
        db.upgrade()
        for b in reversed(domains["b"]):
            assert submit(db,300+b,["Recover",b])=="accepted"
            assert submit(db,400+b,["Closed",b,1,2,False])=="ignored"
            assert submit(db,500+b,["Closed",b,2,b%3,b%4==0])=="accepted"
        assert [x for x in effects(db) if x[0]=="Answers"]==[
            answer(b,b%3,b%4==0) for b in reversed(domains["b"])]
        print("16 named batches, reverse close order OK")
    finally: domains["b"]=old

def checked(root,fault):
    db=Store(root,P if fault=="money" else W,fault)
    db.protect=True
    if fault=="money":
        for i,e in enumerate([["Reserve"],["Issue"],["Lost",1],["Unknown",1],["Tick"],["Wake"],["Reserve"]]):
            assert submit(db,i,e)=="accepted"
        event=["Issue"]
    else:
        for i,e in enumerate([["Admit",1],["Admit",2],["Recover",1]]):
            assert submit(db,i,e)=="accepted"
        event=["Closed",1,1 if fault=="stale" else 2,2,False]
    prior=db.read()
    try:
        if fault=="swap": db.upgrade()
        else: assert db.apply(9,event)=="accepted"
    except Blocked as e:
        assert db.read()==prior
        db.fault=""
        if fault=="swap": db.upgrade()
        else: assert db.apply(9,event)==("ignored" if fault=="stale" else "accepted")
        return str(e)
    return "ok"

with tempfile.TemporaryDirectory() as root:
    for fault,verdict in [("money","encoding"),("swap","bindings"),("decode","encoding"),
                          ("route","delivery"),("stale","delivery"),("","ok")]:
        assert checked(root,fault)==verdict
    print("five corruptions blocked and retried, healthy control admitted")
    assert payout(root,"")==[41,41]
    assert payout(root,"money")==[41,42]
    db=Store(root,W,"stale")
    submit(db,1,["Admit",1])
    submit(db,2,["Admit",2])
    submit(db,3,["Recover",1])
    assert submit(db,4,["Closed",1,1,2,False])=="accepted"
    assert effects(db)[-1]==answer(2,2,False)
    print("misrouted obsolete delivery settled live batch 2")
    wider(root)
    for fault in ["","swap","decode","route"]:
        r=overlap(root,fault)
        assert r["runs"]==144
        if not fault: assert not r["wrong_batch"] and not r["binding_drift"]
        else:
            assert r["wrong_batch"]==144 and r["wrong_inbox"]==112
            assert r["missing"]==(64 if fault=="route" else 0)
```

#### File surface.py

```python
from graphs import compare,tlc_graph
from core import *
from runone import build,tlc

def exact(pattern,s):
    m=re.fullmatch(pattern,s)
    check(m is not None,"unsupported source: "+s)
    return m.groups()

def settlement(source):
    # One loop with two fallible waits, an early exit and a sleep.
    ls=[x.strip() for x in source.strip().splitlines()]
    check(len(ls)==8 and ls[:2]==["task settle(payment) {","loop {"] and ls[-2:]==["}","}"],"loop")
    calls=[]
    for line in ls[2:4]:
        calls.append(exact(r"if await Bank\.(\w+)\(payment\) == (\w+) \{ return (\w+)\(payment\) \}",line))
    check([c[:2] for c in calls]==[("attempt","Paid"),("lookup","Found")],"unsupported wait order")
    cond,result=exact(r"if (.+) \{ return (\w+)\(payment\) \}",ls[4])
    delay,=exact(r"await sleep\(([1-9][0-9]*)\)",ls[5])
    # Library owns the issue protocol, fixed frame and expiry behavior.
    old=Path("Payout.g").read_text()
    out=[old[:old.index("on Ack")]]
    for (event,src),(_,_,answer) in zip([("Ack","Sent"),("Found","Looking")],calls):
        out.extend([f"on {event}(g) {{",f"finish payment from {src}",f"emit {answer}(key)","}"])
    out+=["on Lost(g) {","move payment from Sent to Looking","emit Lookup(key, attempts)","}"]
    out+=[f"on Unknown(g) when not ({cond}) {{","move payment from Looking to Sleeping",
          f"wake = now + {delay}","}",f"on Unknown(g) when {cond} {{","finish payment from Looking",
          f"emit {result}(key)","}","on Wake when now >= wake and now < cutoff {",
          "move payment from Sleeping to Ready","}",old[old.index("on Expire"):]]
    return "\n".join(out)

# Parse the small pure function into a branch tree. No eval or host calls.
def classifier(source):
    lines=[s.strip() for s in re.sub(r"(?m)^( *)} else",r"\1}\nelse",source).splitlines() if s.strip()]
    check(lines[:4]==["fn classify(parts: List<Part>, report: FinalReport) -> List<Result> {",
          "var results = []","var stopped = false","for part in parts {"],"definition")
    check(lines[-3:]==["}","return results","}"],"return")
    body=lines[4:-3]
    def block():
        code=[]
        while body and body[0]!="}":
            line=body.pop(0)
            if line.startswith("if "):
                arms=[]
                while True:
                    cond,=exact(r"if (.*) \{",line)
                    check(cond in ["part.isWrite and report.confirmed(part.id)","report.rejected",
                                   "stopped","part.isWrite"],"guard")
                    arms.append((cond,block()))
                    tail=body.pop(0)
                    if tail=="else {":
                        arms.append(("otherwise",block()))
                        break
                    check(tail.startswith("else if "),"else")
                    line=tail[5:]
                code.append(("branch",arms))
            elif line.startswith("stopped = "):
                flag,=exact(r"stopped = (true|false)",line)
                code.append(("stop",flag=="true"))
            else:
                v,=exact(r"results.push\((.*)\)",line)
                check(v in ["Stored","StoredError","Blocked","Refused","if part.isRead { Read } else { Published }",
                            "if part.isRead { Read } else { Blocked }"],"result")
                code.append(("push",v))
        check(body and body.pop(0)=="}","block")
        return code
    body.append("}")
    code=block()
    check(not body,"trailing code")
    def classify(parts,n,bad):
        seen,stopped,out=0,False,[]
        def walk(xs):
            nonlocal stopped
            for op,v in xs:
                if op=="stop": stopped=v
                if op=="push": out.append(("Read" if part=="R" else v.split()[-2]) if v.startswith("if ") else v)
                if op=="branch":
                    tests={"otherwise":True,"part.isWrite":part=="S","stopped":stopped,
                           "report.rejected":bad,"part.isWrite and report.confirmed(part.id)":part=="S" and seen<=n}
                    walk(next(branch for cond,branch in v if tests[cond]))
        for part in parts:
            seen+=part=="S"
            walk(code)
        check(len(out)==len(parts),"caller count")
        return out
    return classify

def specialize(source):
    f=classifier(source)
    rows=[(k,r,f("HRSHS",k,r)) for k in range(3) for r in [False,True]]
    # For each result choose a short decision tree that separates the six observed rows.
    def column(i,rs):
        if len({r[2][i] for r in rs})==1: return show(rs[0][2][i])
        choices=[]
        for pred,test in [("rejected",lambda r:r[1]),("n >= 1",lambda r:r[0]>=1),("n == 2",lambda r:r[0]==2)]:
            yes,no=[r for r in rs if test(r)],[r for r in rs if not test(r)]
            if yes and no: choices.append(f"({column(i,yes)} if {pred} else {column(i,no)})")
        return min(choices,key=len)
    w=Path("Writer.g").read_text().split("    let stored =")[0]
    names=["held","readResult","first","middle","second"]
    for i,name in enumerate(names): w+=f"    let {name} = {column(i,rows)}\n"
    return w+"    emit Answers(owners[b], "+", ".join(names)+")\n}\n"

def oracle(parts,n,bad):
    # Independent, by position of first failing storage call.
    writes=[i for i,x in enumerate(parts) if x=="S"]
    cut=(writes[0] if bad and writes else writes[n] if n<len(writes) else len(parts))
    def answer(i,x):
        if i in writes[:n]: return "StoredError" if bad else "Stored"
        if i==cut: return "Refused"
        if i>cut: return "Blocked"
        return "Read" if x=="R" else "Published"
    return [answer(i,x) for i,x in enumerate(parts)]

pay=Path("settle.g").read_text()
writer=Path("classify.g").read_text()
edited=writer.replace("stopped = true","stopped = false",1)
f,broken=classifier(writer),classifier(edited)
leak=writer.replace("results.push(Blocked)","results.push(if part.isRead { Read } else { Blocked })")
leaky=classifier(leak)
assert specialize(leak)==specialize(writer)
assert leaky("SR",0,False)==["Refused","Read"] and f("SR",0,False)==["Refused","Blocked"]
total=wrong=leaked=0
for length in range(8):
    for parts in itertools.product("HRS",repeat=length):
        for k in range(parts.count("S")+1):
            for reject in [False,True]:
                expected=oracle(parts,k,reject)
                assert f(parts,k,reject)==expected
                wrong+=broken(parts,k,reject)!=expected
                leaked+=leaky(parts,k,reject)!=expected
                total+=1
print("classifications",total,"mutant errors",wrong,"invisible to HRSHS",leaked)
for name,src,bad in [("Payout",settlement(pay),settlement(pay.replace("sleep(1)","sleep(2)"))),
                     ("Writer",specialize(writer),specialize(edited))]:
    d="From"+name
    c=build(name,src,d)
    Path(d+"/expanded.g").write_text(src)
    assert tlc(name,d,True).returncode==0
    assert compare(c,d)
    assert tlc_graph(d)==tlc_graph(name)
    print(d,"matches explicit graph")
    build(name,bad,d+"Fault")
    p=tlc(name,d+"Fault")
    assert p.returncode and "Action property Correct is violated" in p.stdout
try: settlement(pay.replace("await sleep(1)","var first = true\n        await sleep(1)"))
except ValueError: print("unsupported local rejected")
else: raise AssertionError()
```

</details>
