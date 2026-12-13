# Can a proved reservation still pay twice?

**Yes in this experiment.** On the first call the bank recorded key 41 and the reply was lost. A faulty serializer changed the next key to 42. The bank honored its promise to deduplicate each key and recorded two payments. The function computing both reservations had passed verification. The independent model detected the second posting.

This is a 13 December 2026 design experiment. We ran a small [Dafny](https://dafny.org/v4.11.0/DafnyRef/DafnyRef) program, its Python translation, an in-memory SQLite round trip and [TLC](https://lamport.azurewebsites.net/tla/tools.html). The application under test is one reservation function. The host, bank and protocol are reduced test fixtures. No Gamma compiler, deployed runner, real bank, GitHub workflow or Lean proof is involved.

## What was checked

1. **Proof over mathematical integers.** Given a positive amount, an attempt count from zero to five and the caller's evidence, the method issues exactly when the request and amount agree with approval, the budget permits it and the clock is before cutoff. A successful reservation increments the count once and preserves the request, amount and key. This is conditional on trustworthy inputs. It does not prove that an approver exists or that the database contains the latest count.
2. **Observe what leaves storage.** Run the verified method after translation, store its results as JSON and read them back. The table has 36 distinct inputs. For a fixed request 7, amount 100, key 41 and cutoff 10, vary the six counts, times 9 and 10 and three approvals. Use a match, a different ID with the same amount, and the same ID with a different amount. A bad adapter can corrupt this table.
3. **Explore histories.** TLC reads those rows as possible decisions. A separate handwritten specification models a pause that crosses the deadline, a last check at dispatch, an atomic bank accepting one posting per key, and a lost reply after acceptance followed by another decision. The model tracks actual call and posting counts separately. Its expected request, amount and key are fixed independently of the observed rows.

The model admits an uneventful schedule with valid approval, no expiry and prompt acknowledgment. It must pay. Other schedules can stop without confirmation. `Stopped` represents the end of automatic attempts, with no claim that a case was transferred. Weak fairness on the combined next-step action rules out doing nothing forever while a step remains possible. Every retry consumes budget, time crosses the deadline at most once and the bank never forgets a key. These simplifications matter.

## Observed results

| Single change | First relevant result |
|---|---|
| Original | One method verified, zero audit findings. TLC found 50 distinct states and no violation. |
| Add one to the amount in the method | Dafny rejected the postcondition. |
| Return no reservation for everyone | Dafny rejected the positive direction of the admission rule. |
| Permit a sixth attempt | Dafny rejected the postcondition. |
| Change the amount during serialization | TLC violated `RightCall` on the first call. |
| Change the key during serialization after the first attempt | TLC violated `OnePosting` with keys 41 and 42. |
| Allow a pause across expiry without rechecking before the call | TLC violated `RightCall` with the original, unchanged reservation. |
| Remove provider deduplication | TLC violated `OnePosting` even with an unchanged key. |
| Drop every positive decision in the adapter | TLC violated `Works`. A prohibition on bad sends alone would accept this. |

All four Dafny variants were audited separately with zero findings. An audit checks for specified proof escapes. A clean audit can coexist with a failed verification. The three failing methods were never translated for the model. Each later experiment began with the same successful translation.

The model could still be wrong about the production system. In particular it trusts the dispatch protocol and the atomic bank transition. It does not model parallel workers, network delay after local issuance, a real receipt lookup, key retention, clock skew, forged evidence, cancellation, authorization changes or an upgrade. Enumerating the table is **one way to check this finite interface**. It gives no general proof that a compiler, database, transport or other executable implements these transitions.

## Reproduce

Use Python 3 with SQLite, Dafny 4.11.0, a JDK and a TLC jar. Tested with Python 3.9.6, JDK 21 and TLC 2 from the repository's local tools. From the repository root set `DAFNY_BIN` to the Dafny executable if needed, and set `TLC_JAR` if the jar lives elsewhere. Use absolute paths in these environment variables. This command creates an isolated directory and leaves the counterexamples there.

```sh
set -eu
export TLC_JAR=${TLC_JAR:-"$PWD/tools/tla2tools.jar"}
doc=$PWD/04-bench/proof-to-outbox.md
scratch=$(mktemp -d)
cd "$scratch"
awk '/^```dafny$/ {p=1;next} /^```$/ {p=0} p' "$doc" > Reserve.dfy
awk '/^```tla$/ {p=1;next} /^```$/ {p=0} p' "$doc" > Check.tla
awk '/^```python$/ {p=1;next} /^```$/ {p=0} p' "$doc" > probe.py
python3 probe.py
pwd
```

The driver expects each negative control to fail for its named reason. Run without Python optimization. Each TLC run saves its full output to a separate log.

<details>
<summary>Reservation method and its proof obligations</summary>

```dafny
method Reserve(id: int, amount: int, key: int, approvedId: int, approvedAmount: int,
               used: nat, now: int, cutoff: int)
    returns (issue: bool, count: nat, outId: int, outAmount: int, outKey: int)
  requires amount > 0 && used <= 5
  ensures issue <==> (approvedId == id && approvedAmount == amount &&
                       used < 5 && now < cutoff)
  ensures count == used + (if issue then 1 else 0) && count <= 5
  ensures issue ==> (outId == id && outAmount == amount && outKey == key)
{
  issue := approvedId == id && approvedAmount == amount && used < 5 && now < cutoff;
  count := if issue then used + 1 else used;
  outId, outAmount, outKey := id, amount, key;
}
```

</details>

<details>
<summary>Independent TLA+ model and properties</summary>

Each row contains an evidence selector, used count, expiry flag, issue decision, next count, request, amount and key. Evidence selector 0 is the matching approval. `Rows.tla` contains the observed table. `Check.cfg` selects the properties and the environmental assumptions for each run.

```tla
---- MODULE Check ----
EXTENDS Naturals, Rows
CONSTANTS Fence, Dedup
VARIABLES evidence, healthy, expired, phase, used, cmd, keys, calls, postings, valid
vars == <<evidence, healthy, expired, phase, used, cmd, keys, calls, postings, valid>>

Init ==
  /\ evidence \in 0..2
  /\ healthy \in BOOLEAN
  /\ healthy => evidence = 0
  /\ expired = FALSE
  /\ phase = "Ready"
  /\ used = 0 /\ cmd = <<>> /\ keys = {}
  /\ calls = 0 /\ postings = 0 /\ valid = TRUE

Reserve ==
  /\ phase = "Ready"
  /\ \E row \in Results :
       /\ <<row[1],row[2],row[3]>> = <<evidence,used,expired>>
       /\ phase' = IF row[4] THEN "Queued" ELSE "Stopped"
       /\ used' = row[5]
       /\ cmd' = <<row[6],row[7],row[8]>>
  /\ UNCHANGED <<evidence,healthy,expired,keys,calls,postings,valid>>

Tick ==
  /\ ~healthy /\ ~expired /\ phase \in {"Ready","Queued"}
  /\ expired' = TRUE
  /\ UNCHANGED <<evidence,healthy,phase,used,cmd,keys,calls,postings,valid>>

Send ==
  /\ phase = "Queued" /\ (~expired \/ ~Fence)
  /\ calls' = calls + 1
  /\ postings' = postings + (IF Dedup /\ cmd[3] \in keys THEN 0 ELSE 1)
  /\ keys' = keys \cup {cmd[3]}
  /\ valid' = (valid /\ evidence = 0 /\ ~expired /\ cmd = <<7,100,41>>)
  /\ phase' \in (IF healthy THEN {"Paid"} ELSE {"Paid","Ready"})
  /\ UNCHANGED <<evidence,healthy,expired,used,cmd>>

Stop ==
  /\ phase = "Queued" /\ expired /\ Fence /\ phase' = "Stopped"
  /\ UNCHANGED <<evidence,healthy,expired,used,cmd,keys,calls,postings,valid>>

Next == Reserve \/ Tick \/ Send \/ Stop \/
        (phase \in {"Stopped","Paid"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
OnePosting == postings <= 1
RightCall == valid
WithinBudget == calls <= used /\ used <= 5
Finishes == <>(phase \in {"Stopped","Paid"})
Works == healthy => <>(phase = "Paid" /\ postings = 1)
====
```

</details>

<details>
<summary>Python experiment driver</summary>

```python
from pathlib import Path
from itertools import product
import os, sys, json, sqlite3, subprocess as sp
if not __debug__:
    raise RuntimeError('Assertions must be enabled')
dfy = os.getenv('DAFNY_BIN','dafny')
jar = Path(os.environ['TLC_JAR']).resolve()
def run(args):
    p = sp.run(args, stdout=sp.PIPE, stderr=sp.STDOUT, text=True)
    return p.returncode,p.stdout
for mode in ['base','add','deny','six']:
    s = Path('Reserve.dfy').read_text()
    if mode=='add': s=s.replace('id, amount, key;', 'id, amount + 1, key;')
    if mode=='deny': s=s.replace('issue := approvedId','issue := false && approvedId')
    if mode=='six': s=s.replace('used < 5 && now < cutoff;', 'used <= 5 && now < cutoff;')
    file=Path('Test.dfy')
    file.write_text(s)
    rc,out=run([dfy,'verify',file])
    assert (rc==0 if mode=='base' else rc!=0 and 'postcondition' in out),out
    ac,audit=run([dfy,'audit',file])
    assert ac==0 and '0 findings' in audit,audit
    print(mode, out.strip().splitlines()[-1],flush=True)
sp.run([dfy,'translate','py','--include-runtime','Reserve.dfy'],check=True)
sys.path.insert(0,'Reserve-py')
import module_
db=sqlite3.connect(':memory:')
db.execute('create table queue(data text)')
for mode,expected in [('base',None),('sqlite','RightCall'),('rotate','OnePosting'),
                      ('pause','RightCall'),('no-dedup','OnePosting'),('drop','Works')]:
    db.execute('delete from queue')
    with db:
        for e,used,late in product(range(3),range(6),(False,True)):
            aid,amt=[(7,100),(8,100),(7,101)][e]
            ok,n,i,a,k=module_.default__.Reserve(7,100,41,aid,amt,used,10 if late else 9,10)
            if mode=='sqlite': a+=1
            if mode=='rotate' and used>0: k+=1
            if mode=='drop': ok=False
            db.execute('insert into queue values (?)',(json.dumps([e,used,late,ok,n,i,a,k]),))
    rows=[json.loads(x) for x, in db.execute('select data from queue')]
    assert len(rows)==len({tuple(r[:3]) for r in rows})==36
    def enc(r): return '<<'+','.join(str(v).upper() for v in r)+'>>'
    Path('Rows.tla').write_text('---- MODULE Rows ----\nResults == {\n'+',\n'.join(map(enc,rows))+'}\n====\n')
    cfg = f"""SPECIFICATION Spec
CONSTANTS Fence = {str(mode!='pause').upper()} Dedup = {str(mode!='no-dedup').upper()}
INVARIANTS OnePosting RightCall WithinBudget
PROPERTIES Finishes Works
"""
    Path('Check.cfg').write_text(cfg)
    rc,out=run(['java','-XX:+UseParallelGC','-cp',jar,'tlc2.TLC','-workers','1','-cleanup','Check.tla'])
    Path(mode+'.log').write_text(out)
    assert (rc==0 and 'No error has been found' in out if expected is None else
            rc!=0 and any(expected in l and 'violated' in l for l in out.splitlines() if 'Error:' in l)),out[-2200:]
    print(mode,expected or 'pass',[l for l in out.splitlines() if 'distinct states found' in l][-1],flush=True)
```

</details>
