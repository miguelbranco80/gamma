# Which Writer mistakes can an ordinary module prevent?

13 December 2026 · Local experiment in Dafny 4.11.0, Python 3.9.6 and in-memory SQLite 3.51.0

**A caller selected the wrong valid ticket for the same work.** The one-argument edit passed the structural checks and every restriction on side effects. It changed the answer in 10,133 of 10,388 deliberately paired cases. A postcondition tying each answer to the *intended* ticket rejected the edit. Then we dropped the last receipt in a SQL query. The same verified function gave the wrong answer in all 7,108 cases where the query changed anything.

## The promise

This isolates one question from the [Pi Writer incident](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md). Assume storage accepts a prefix and refuses the next write. We leave out ambiguous rejection after a receipt, crashes, publishing and scheduling.

Start at zero. A held edit H adds 1 in memory. A stored write S adds 2 if acknowledged. A read R observes the current value. Each caller gets its own result in admission order. Successful edits return the new value. The first unacknowledged S gets its own refusal (−1). Every later caller gets a session failure (−2). Thus H R S with zero receipts gives [1, 1, −1]. S R S H with one receipt gives [2, 2, −1, −2]. The numbers make order visible. This is a test policy.

## One program, two contracts

The planner consumes an opaque ticket containing work and a receipt count. Its caller also holds another ticket for the same operations. The **structural** contract requires one result per caller, a lower bound of −2 and refusal only at an S. The **exact** version adds a rule at both boundaries and the loop invariants needed to prove it. For each position count preceding writes, count writes through this position and sum edits through this position. If the first count exceeds the receipt count, return −2. Otherwise if the second exceeds it, return −1. Otherwise return the sum.

The implementation scans once and buffers results in pairs. The proof reasons about arbitrary finite batches and natural receipt counts under the caller’s same-operations precondition. Applying that proof to Python assumes a faithful translation. A separate Python oracle runs operations serially until it exhausts an iterator of receipts, then fills the failed suffix. We compared the entire result of the translated Dafny program on every H/S/R string of length 0–7 and every valid prefix length. Each edit changes one line from the original. “Reject” means that a proof failed. An observed wrong result separately establishes an error.

| Edit | Structural | Exact | Wrong vectors out of 10,388 |
|---|---|---|---:|
| Original, or flush results singly or in threes | Pass | Pass | 0 each |
| Fail to flush the tail | Reject | Reject | 7,996 |
| Let H own the refusal | Reject | Reject | 4,372 |
| Count H as consuming a receipt | Pass | Reject | 6,981 |
| Give every later S its own refusal | Pass | Reject | 4,083 |
| Increment on a read | Pass | Reject | 7,108 |
| Select the other ticket | Pass | Reject | 10,133 |
| Suppress refusal from position eight onward | Pass | Reject | 0 |
| Stop updating the internal sum after refusal | Pass | Reject initially | 0 |

The eighth-position fault deliberately targets the test bound. Seven H followed by S with no receipts returned 9 to the last caller instead of −1 in a separate run. Conversely, the last edit was safe. A loop invariant required the sum to remain accurate even after nobody could observe it. Requiring that accuracy only while the preceding write count is within budget restored the proof with **no change to the public contract**. The grouping controls change output buffering only. There is no measurement of concurrent group commit.

## What each restriction buys

- **Construction.** As in [Leino and Nelson’s analysis of module boundaries](https://www.microsoft.com/en-us/research/publication/data-abstraction-information-hiding/), the scope of a guarantee matters. The Dafny client could not construct a ticket claiming zero receipts. Revealing the representation let that edit pass structural verification and spoil 7,108 vectors. Exact verification still rejected it. Python can construct the generated ticket directly, as the harness does.
- **Effects.** [Lucassen and Gifford](https://research.ibm.com/publications/polymorphic-effect-systems) distinguish possible effects from return types. Printing the receipt count passed exact verification with print tracking off. All 10,388 vectors remained correct and every run printed. Enabling [Dafny’s print tracking](https://dafny.org/v4.11.0/DafnyRef/DafnyRef) blocked it. In a separate static control we supplied a nonempty log array. Empty heap read and write permissions rejected a read and a write respectively. Granting each requested permission let that version verify.
- **Agreement.** [Dafny’s modular verification](https://www.microsoft.com/en-us/research/publication/dafny-automatic-program-verifier-functional-correctness-2/) let the caller rely on the planner’s contract. The exact rule refers to the caller’s intended ticket even when the planner receives another. In real code, first try giving the caller only one ticket. We deliberately supplied a competing one to test substitution.

## Where the guarantee ends

The SQLite adapter reads original caller positions and hands their count to the planner. Shifting each position by one corrupted 7,108 lists. Reversing order corrupted 4,083. Both preserved every result vector. Comparing the list with the expected ordered prefix of that length flagged all these changes. Dropping the last row passed every such comparison. A genuine shorter prefix and a truncated one look identical.

Adding a separately stored count to the comparison flagged all 7,108 truncations and no original cases. This test assumes that count is accurate. Both tables were populated from the fixture. A common upstream mistake could corrupt both. A flag signals a discrepancy, leaving recovery unspecified.

**Decision.** Use a small checked module for this calculation. Preserve the receipt evidence through decoding. Put the exact rule at the caller that knows which work was intended. Dafny provided stronger checks than a conventional type checker. This experiment compared contracts within Dafny. These planted edits and one author’s oracle cannot estimate defect rates or maintenance cost. I would reconsider the proof burden if fresh, blinded changes repeatedly required repairs unrelated to observable behavior and an independent runtime check caught the same faults before release. A richer language would earn a trial if it prevented substitutions across real adapters with less repeated specification.

## Reproduce

Save this Markdown as `report.md` in an empty directory. Install Dafny 4.11.0 with its bundled solver and Python 3 with SQLite. Put `dafny` on PATH or set `DAFNY_BIN`. Run in the empty directory.

```sh
awk '/^```dafny$/{copy=1;next} /^```$/{copy=0} copy' report.md > Writer.dfy
awk '/^```python$/{copy=1;next} /^```$/{copy=0} copy' report.md > trial.py
python3 trial.py
```

The script checks expected verdicts and runs a separate audit on every program that resolves. The original verified seven checks. All 31 audits reported zero findings, including audits of programs with failed proofs. Four attempts stopped during resolution. Translation uses `--no-verify` only after checking each selected source separately so we can also observe faulty code. Counts are per variant. The harness pairs zero receipts with all receipts and each positive count with zero.

<details>
<summary>Writer.dfy</summary>

```dafny
module Storage {
  export provides Input, Ops, Count reveals Op
  datatype Op = H | S | R
  datatype Input = Ticket(xs: seq<Op>, k: nat)
  function Ops(t: Input): seq<Op> { t.xs }
  function Count(t: Input): nat { t.k }
}

module Writer {
  import opened Storage
  ghost function Before(xs: seq<Op>, i: nat): nat
    requires i <= |xs|
  { if i == 0 then 0 else Before(xs,i-1) + (if xs[i-1] == S then 1 else 0) }
  ghost function Value(xs: seq<Op>, i: nat): nat
    requires i <= |xs|
  { if i == 0 then 0 else Value(xs,i-1) + (match xs[i-1] case H => 1 case R => 0 case S => 2) }
  ghost function Due(t: Input, i: nat): int
    requires i < |Ops(t)|
  {
    if Before(Ops(t),i) > Count(t) then -2
    else if Before(Ops(t),i+1) > Count(t) then -1
    else Value(Ops(t),i+1)
  }
  method Plan(t: Input) returns (out: seq<int>)
    reads {}
    modifies {}
    ensures |out| == |Ops(t)|
    ensures forall j :: 0 <= j < |out| ==> out[j] >= -2 && (out[j] == -1 ==> Ops(t)[j] == S)
    ensures forall j :: 0 <= j < |out| ==> out[j] == Due(t,j) // exact
  {
    var xs, k := Ops(t), Count(t);
    var i, r, v := 0, 0, 0;
    var buf: seq<int> := [];
    out := [];
    while i < |xs|
      invariant 0 <= i <= |xs| && |out + buf| == i && v >= 0
      invariant forall j :: 0 <= j < i ==> (out + buf)[j] >= -2 && ((out + buf)[j] == -1 ==> xs[j] == S)
      invariant r == Before(xs,i) && v == Value(xs,i) // exact
      invariant forall j :: 0 <= j < i ==> (out + buf)[j] == Due(t,j) // exact
    {
      var x := xs[i];
      v := v + (if x == R then 0 else if x == S then 2 else 1);
      var y := if r > k then -2 else if x == S && r == k then -1 else v;
      r := r + (if x == S then 1 else 0);
      ghost var prev := out + buf;
      buf := buf + [y];
      if |buf| == 2 { out, buf := out + buf, []; }
      assert out + buf == prev + [y];
      i := i + 1;
    }
    out := out + buf;
  }
  method Run(t: Input, other: Input) returns (out: seq<int>)
    requires Ops(t) == Ops(other)
    reads {}
    modifies {}
    ensures |out| == |Ops(t)|
    ensures forall j :: 0 <= j < |out| ==> out[j] >= -2 && (out[j] == -1 ==> Ops(t)[j] == S)
    ensures forall j :: 0 <= j < |out| ==> out[j] == Due(t,j) // exact
  {
    out := Plan(t);
  }
}
```

</details>

<details>
<summary>trial.py</summary>

```python
import io, itertools, os, sqlite3, subprocess, sys, tempfile
from contextlib import redirect_stdout
from pathlib import Path

# Independent serial execution. A read sees the value at its own turn.
def oracle(xs, k):
    budget = iter(range(k))
    value, out = 0, []
    for x in xs:
        if x == 'S' and next(budget, None) is None:
            return out + [-1] + [-2] * (len(xs) - len(out) - 1)
        if x == 'H': value += 1
        if x == 'S': value += 2
        out.append(value)
    return out

def exercise(name):
    sys.path.insert(0, 'Writer-py')
    import _dafny, Writer, Storage
    keys = {c: getattr(Storage, 'Op_'+c)() for c in 'HSR'}
    db = sqlite3.connect(':memory:')
    db.execute('create table ack(batch integer, pos integer)')
    db.execute('create table manifest(batch integer, n integer)')
    # Each query is an alternative to the original adapter.
    queries = {'original':'select pos from ack where batch=1 order by pos',
               'shift':'select pos+1 from ack where batch=1 order by pos',
               'short':'select pos from ack where batch=1 order by pos limit max(0,(select count(*)-1 from ack))',
               'reverse':'select pos from ack where batch=1 order by pos desc'}
    totals = {q:[0,0,0,0,0,0] for q in queries}
    cases = wrong = printed = 0
    first = None
    for n in range(8):
        for xs in itertools.product('HSR', repeat=n):
            ops = _dafny.Seq([keys[c] for c in xs])
            positions = [i for i,x in enumerate(xs) if x == 'S']
            for k in range(len(positions)+1):
                cases += 1
                expect = oracle(xs,k)
                db.execute('delete from ack')
                db.executemany('insert into ack values(1,?)', [(p,) for p in positions[:k]])
                db.execute('delete from manifest')
                db.execute('insert into manifest values(1,?)', (k,))
                manifest = db.execute('select n from manifest where batch=1').fetchone()[0]
                # A second valid ticket has the same work but a different receipt count when possible.
                other = Storage.Input_Ticket(ops, len(positions) if k == 0 else 0)
                for q,sql in queries.items():
                    if name != 'base' and q != 'original': continue
                    rows = [p for p, in db.execute(sql)]
                    ticket = Storage.Input_Ticket(ops,len(rows))
                    stream = io.StringIO()
                    with redirect_stdout(stream):
                        got = list(Writer.default__.Run(ticket,other))
                    bad = got != expect
                    reject = rows != positions[:len(rows)]
                    if q == 'original':
                        assert rows == positions[:k]
                        wrong += bad
                        printed += bool(stream.getvalue())
                        if bad and first is None: first = (''.join(xs),k,expect,got)
                    row = totals[q]
                    row[0] += rows != positions[:k]
                    row[1] += bad
                    row[2] += reject
                    row[3] += bad and not reject
                    guarded = reject or len(rows) != manifest
                    row[4] += guarded
                    row[5] += bad and not guarded
    assert cases == 10388
    assert bool(wrong) == (name in {'held','consume','allown','read','swap','drop','forge'})
    assert printed == (cases if name == 'leak' else 0)
    print(name,cases,wrong,printed,first)
    if name == 'overfit':
        xs = 'HHHHHHHS'
        t = Storage.Input_Ticket(_dafny.Seq([keys[c] for c in xs]),0)
        got = list(Writer.default__.Run(t,t))
        assert got != oracle(xs,0)
        print('separate witness',xs,0,oracle(xs,0),got)
    if name == 'base':
        assert totals['original'] == [0]*6
        assert all(row[0] == row[4] and row[5] == 0 for row in totals.values())
        assert totals['short'][3] > 0
        print('DB changed/wrong/rejected/wrong-if-accepted/checked/remainder',totals)

mutants = {
    'base':None,
    'groups1':('|buf| == 2','|buf| == 1'),
    'groups3':('|buf| == 2','|buf| == 3'),
    'freeze':('v := v +','v := if r > k then v else v +'),
    'held':('x == S && r == k','x != R && r == k'),
    'consume':('r + (if x == S','r + (if x != R'),
    'allown':('if r > k then -2','if r > k then (if x == S then -1 else -2)'),
    'read':('if x == R then 0','if x == R then 1'),
    'overfit':('r == k then -1','r == k && i < 7 then -1'),
    'swap':('Plan(t);','Plan(other);'),
    'drop':('out := out + buf;', 'out := out;'),
    'forge':('Plan(t);','Plan(Ticket(Ops(t),0));'),
    'leak':('Plan(t);','Plan(t); print Count(t);')
}

def main():
    dfy = os.environ.get('DAFNY_BIN','dafny')
    print(subprocess.check_output([dfy,'--version'],text=True).strip(),sys.version.split()[0],sqlite3.sqlite_version)
    runner = Path(__file__).resolve()
    source = runner.with_name('Writer.dfy').read_text()
    audits = 0
    with tempfile.TemporaryDirectory() as tmp:
        for name,edit in mutants.items():
            s = source
            if edit:
                old,new = edit
                assert s.count(old) == 1, edit
                s = s.replace(old,new)
            def gate(label,code,tracked=True,run=False):
                nonlocal audits
                flags = ['--reads-clauses-on-methods'] + ['--track-print-effects']*tracked
                def call(*cmd):
                    p = subprocess.run([dfy,*cmd,'Writer.dfy',*flags],cwd=tmp,
                                       stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
                    return p.returncode,p.stdout
                Path(tmp,'Writer.dfy').write_text(code)
                rc,msg = call('verify')
                if 'resolution/type errors' in msg:
                    assert rc and (('identifier: Ticket' in msg and name == 'forge')
                                   or ('print statement' in msg and name == 'leak')), msg
                    print(name,label,'resolution error',flush=True)
                    return
                expected = (label in ('frame-control','frame-permitted') or label in ('repaired','open-shape','untracked') or
                            label == 'shape' and name not in ('held','drop','leak','forge') or
                            label == 'exact' and name in ('base','groups1','groups3'))
                assert (rc == 0) == expected, msg
                error = {'frame-write':'enclosing context', 'frame-read':'insufficient reads'}.get(label,'could not be proved')
                assert 'verified,' in msg and (error in msg if rc else '0 errors' in msg),msg
                audit,log = call('audit')
                assert not audit and '0 findings' in log,log
                audits += 1
                print(name,label,msg.strip().splitlines()[-1],flush=True)
                if run:
                    # Execute even faulty programs to check that the observer distinguishes them.
                    failed,log = call('translate','py','--include-runtime','--no-verify')
                    assert not failed,log
                    subprocess.run([sys.executable,str(runner),name],cwd=tmp,check=True)
            weak = '\n'.join(line for line in s.splitlines() if '// exact' not in line)
            gate('shape',weak)
            gate('exact',s,run=name not in ('forge','leak'))
            if name == 'base':
                left,right = s.split('method Run')
                right = right.replace('other: Input)', 'other: Input, log: array<int>)')
                right = right.replace('requires Ops(t)', 'requires log.Length > 0\n    requires Ops(t)')
                gate('frame-control',left+'method Run'+right)
                for label,stmt,scope in [('frame-write','log[0] := Count(t);','modifies'),
                                         ('frame-read','var z := log[0];','reads')]:
                    edited = right.replace('Plan(t);','Plan(t); '+stmt)
                    gate(label,left+'method Run'+edited)
                    permit = edited.replace(scope+' {}',scope+' {log}')
                    gate('frame-permitted',left+'method Run'+permit)
            if name == 'forge':
                for label,code in [('open-shape',weak),('open-exact',s)]:
                    gate(label,code.replace('provides Input, Ops, Count reveals Op',
                                            'reveals Input, Ops, Count, Op'),run=label=='open-exact')
            if name == 'leak':
                gate('untracked',s,tracked=False,run=True)
            if name == 'freeze':
                gate('repaired',s.replace('&& v == Value(xs,i)','&& (r <= k ==> v == Value(xs,i))'))

    assert audits == 31
    print(audits,'audits with zero findings')

if __name__ == '__main__':
    if len(sys.argv) == 1: main()
    else: exercise(sys.argv[1])
```

</details>
