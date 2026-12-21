# Recheck the three counterexamples

The [review](review.md) separates the resulting claims. These are experiments on existing Gamma and mathematical models of the proposed obligations. Everything below runs in scratch space. No proposed language feature is required.

Use the Gamma checkout at [83d161bb](https://github.com/miguelbranco80/gamma/tree/83d161bb) or the documentation revision containing this notebook. Use the [compiler prerequisites](../../compiler/README.md), Node 24, Rust, Z3, JDK, TLC and Dafny 4.11.0 on PATH. Run `npm ci` and `npm run build:compiler` once if needed. Place TLC in `tools/tla2tools.jar` or set `TLC_JAR`. Run the shell blocks in order in the same Bash session from the checkout root. All new sources, databases and logs go under `gamma-reports`.

## Setup

```sh
set -eu
mkdir -p gamma-reports
scratch=$(mktemp -d "$PWD/gamma-reports/contract-review-XXXXXX")
echo "$scratch"
export TMPDIR="$scratch" DOTNET_CLI_HOME="$scratch"
export DOTNET_BUNDLE_EXTRACT_BASE_DIR="$scratch" DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1 TLC_JAR="${TLC_JAR:-$PWD/tools/tla2tools.jar}"
bench=04-bench/exp17-computation
gamma=compiler/bin/gamma
rustc --edition=2021 -A dead_code "$bench/project.rs" -o "$scratch/project"

build_fixture() {
  "$gamma" check "$scratch/$1.gamma"
  "$gamma" build "$scratch/$1.gamma" "$scratch/$1.ts" --local
}

check_model() {
  local model="$scratch/$1" rc=0
  dafny verify --cores 3 --verification-time-limit 8 "$model.dfy" > "$model.log" || rc=$?
  echo "$1"
  tail -1 "$model.log"
  if grep -Ei 'timed out|time out|inconclusive|internal error|resource limit' "$model.log"
  then return 1
  fi
  if [ "$#" = 1 ]; then
    test "$rc" = 0
    grep -q 'verified, 0 errors' "$model.log"
  else
    test "$rc" = 4
    grep -Fq "$2" "$model.log"
    grep -Fq "$3" "$model.log"
  fi
  dafny audit "$model.dfy" > "$model.audit"
  grep 'completed with 0 findings' "$model.audit"
}
```

## Two shelves and a second search

The new functions use [the previous library](pure.gamma). The bins are anonymous. The smallest bin that fits supplies the request. The caller can repeat this action any number of times. Removing the final sort preserves the quantities on one step.

```sh
cat "$bench/pure.gamma" - <<'GAMMA' > "$scratch/reorder.gamma"
fn take(xs: Chain, i: Nat, units: Nat) -> Chain {
  match xs {
    End => End
    More(c) => if i == 0 { push(c.item - units, c.tail) }
               else { push(c.item, take(c.tail, i - 1, units)) }
  }
}

fn allocate(xs: Chain, units: Nat) -> Chain {
  let i = lowerBound(xs, units)
  if i == size(xs) { xs }
  else { sort(take(xs, i, units)) }
}
GAMMA
sed 's/sort(take(xs, i, units))/take(xs, i, units)/' "$scratch/reorder.gamma" > "$scratch/inplace.gamma"
cat "$bench/numbers.dfy" "$bench/contracts.dfy.in" - <<'DFY' > "$scratch/composition.in"
// @take
  requires i < |values(xs)| && units <= values(xs)[i]
  ensures values(r) == values(xs)[i := values(xs)[i] - units]
  decreases xs
// @allocate
  requires |values(xs)| <= Max && ordered(values(xs)) && tidy(xs)
  ensures |values(r)| == |values(xs)|
  ensures var i := lowerBound(xs,units);
    if i == |values(xs)| then r == xs
    else multiset(values(r)) == multiset(values(xs)[i := values(xs)[i] - units])
  ensures tidy(r)
DFY
cat > "$scratch/next.inc" <<'DFY'
lemma unique(s: seq<int>, k: int, i: int, j: int)
  requires split(s,k,i,i) && split(s,k,j,j)
  ensures i == j
{
  if i < j { assert s[i] >= k && s[i] < k; }
  if j < i { assert s[j] >= k && s[j] < k; }
}

function many(xs: Chain, orders: seq<G>): (r: Chain)
  requires |values(xs)| <= Max && tidy(xs)
  ensures |values(r)| == |values(xs)| && tidy(r)
  decreases |orders|
{
  if |orders| == 0 then xs
  else (toOrder(xs); many(allocate(xs,orders[0]),orders[1..]))
}
DFY
cat > "$scratch/quantity.inc" <<'DFY'
ghost function member(m: multiset<int>): (v:int)
  requires |m| > 0
  ensures v in m
{ var v :| v in m; v }

ghost function units(m: multiset<int>): int
  decreases |m|
{
  if |m| == 0 then 0
  else var v := member(m); v + units(m - multiset{v})
}

lemma removeOne(m: multiset<int>, v: int)
  requires v in m
  ensures units(m) == v + units(m - multiset{v})
  decreases |m|
{
  var w := member(m);
  assert units(m) == w + units(m - multiset{w});
  if w != v {
    removeOne(m - multiset{w}, v);
    removeOne(m - multiset{v}, w);
    assert m - multiset{w} - multiset{v} == m - multiset{v} - multiset{w};
  }
}

ghost function stock(xs: Chain): int { units(multiset(values(xs))) }
ghost predicate fits(xs: Chain, k: G) {
  exists j :: 0 <= j < |values(xs)| && values(xs)[j] >= k
}

lemma removeAt(s: seq<int>, i: nat, k: int)
  requires i < |s|
  ensures units(multiset(s[i:=s[i]-k])) + k == units(multiset(s))
{
  var a := multiset(s);
  var b := multiset(s[i:=s[i]-k]);
  var rest := multiset(s[..i]) + multiset(s[i+1..]);
  assert s == s[..i]+[s[i]]+s[i+1..];
  assert s[i:=s[i]-k] == s[..i]+[s[i]-k]+s[i+1..];
  assert a == rest + multiset{s[i]};
  assert b == rest + multiset{s[i]-k};
  assert a - multiset{s[i]} == rest == b - multiset{s[i]-k};
  removeOne(a,s[i]);
  removeOne(b,s[i]-k);
}

lemma consumed(xs: Chain, k: G)
  requires |values(xs)| <= Max && tidy(xs) && ordered(values(xs))
  ensures stock(allocate(xs,k)) + (if fits(xs,k) then k else 0) == stock(xs)
{
  var i := lowerBound(xs,k);
  var s := values(xs);
  if i < |s| {
    assert s[i] >= k;
    assert fits(xs,k);
    assert multiset(values(allocate(xs,k))) == multiset(s[i:=s[i]-k]);
    removeAt(s,i,k);
  } else { assert !fits(xs,k); }
}

lemma admission(xs: Chain)
  requires |values(xs)| <= Max
  ensures tidy(sort(xs))
  ensures |values(sort(xs))| <= Max
  ensures stock(sort(xs)) == stock(xs)
{
  assert |values(sort(xs))| == |multiset(values(sort(xs)))|;
  assert |multiset(values(xs))| == |values(xs)|;
}
DFY
```

The first control takes out only the output-order clause of `allocate` and stops at a single call. The second keeps that weaker contract but includes the client `many`. The third asks for ordering directly. The last run checks the full obligation and client with sorting restored.

```sh
for version in inplace reorder; do
  build_fixture "$version"
  "$scratch/project" "$scratch/$version.gamma" "$scratch/composition.in" > "$scratch/$version.dfy"
  cat "$scratch/$version.gamma" - <<'GAMMA' > "$scratch/bins-$version.gamma"
event { Request { units: Nat } }
states v1 { Open(Chain) }

machine Bins(initial: Chain) {
  init() => enter Open(sort(initial))
  state Open(xs) {
    on Request(e) => stay Open(allocate(xs, e.units))
  }
}
GAMMA
  build_fixture "bins-$version"
done
(
  cd "$scratch"
  sed '/^opaque function allocate/,$ { /^  ensures tidy(r)$/d; }' inplace.dfy > weak.inc
  sed '/^function many/,$d' next.inc > unique.inc
  cat weak.inc unique.inc quantity.inc > one.dfy
  cat weak.inc next.inc quantity.inc > next.dfy
  cat inplace.dfy next.inc quantity.inc > promise.dfy
  cat reorder.dfy next.inc quantity.inc > restored.dfy
)
check_model one
check_model next 'function precondition could not be proved' 'many(allocate('
check_model promise 'postcondition could not be proved' 'ensures tidy(r)'
check_model restored
node --input-type=module <<'JS'
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {mkdtempSync} from "node:fs";
import assert from "node:assert/strict";
const tmp=process.env.TMPDIR;
const dir=mkdtempSync(join(tmp,"orders-"));
const chain=xs=>xs.reduceRight((tail,item)=>({tag:"More",value:{item,tail}}),{tag:"End"});
function read(xs) {const a=[];while(xs.tag==="More") {a.push(xs.value.item);xs=xs.value.tail;} return a}
for(const name of ["inplace","reorder"]) {
  const {createBins}=await import(pathToFileURL(join(tmp,"bins-"+name+".ts")));
  const trace=[];
  for (const n of [0,2,1]) {
    const machine=createBins({db:join(dir,name+".sqlite"),externals:{}});
    try {
      const reply=n ? machine.request("batch",{units:n}):machine.create("batch",{initial:chain([1,2])});
      trace.push(read(reply.state.value));
    } finally {await machine.close()}
  }
  console.log(name,trace);
  assert.deepEqual(trace,name==="inplace"?[[1,2],[1,0],[1,0]]:[[1,2],[0,1],[0,0]]);
}
JS
```

The generated function models and the hand-written mathematical iteration are separate from the generated SQLite machine. Check the intermediate state after reopening each time. The independent expected results differ at the very first update.

## Two answers to one shipment

Append the proposed selector, Busy and Unknown rules to the previous independent [ticket checks](tickets.dfy). The public view of the fixture is the whole inventory record. The projection verifies that record. It does not check the code that serializes the public view.

```sh
src=04-bench/exp16-transfer/stock/app.gamma
cp "$src" "$scratch/baseline.gamma"
sed 's/fulfilled: book.fulfilled + old.units/available: book.available + old.units/' "$src" > "$scratch/resell.gamma"
cat > "$scratch/additional.inc" <<'DFY'
lemma selector(b: Inventory, d: Desk)
  ensures current(b,d) == selected(b,d)
{}

lemma busy(b: Inventory, r: ReserveArgs)
  requires total(b) <= Max
  requires r.order > selected(b,r.desk).order && selected(b,r.desk).status == "Held"
  ensures step(b,Reserve(r)).result == "Busy"
  ensures selected(step(b,Reserve(r)),r.desk) == selected(b,r.desk)
{}

lemma unknown(b: Inventory, c: CancelArgs)
  requires total(b) <= Max
  requires c.order != selected(b,c.desk).order
  ensures step(b,Cancel(c)).first == b.first && step(b,Cancel(c)).second == b.second
  ensures step(b,Cancel(c)).result == "Unknown"
{}
DFY
cat > "$scratch/movement.inc" <<'DFY'
function shipped(b: Inventory, e: Input): nat {
  match e
  case Fulfil(f) =>
    var t := selected(b,f.desk);
    if f.order == t.order && t.status == "Held" then t.units else 0
  case Reserve(_) => 0
  case Cancel(_) => 0
}

lemma movement(b: Inventory, e: Input)
  requires total(b) <= Max
  ensures step(b,e).fulfilled == b.fulfilled + shipped(b,e)
{
  match e
  case Reserve(_) =>
  case Cancel(_) =>
  case Fulfil(_) =>
}
DFY
for version in baseline resell; do
  build_fixture "$version"
  stem="$scratch/$version"
  "$scratch/project" "$stem.gamma" "$bench/numbers.dfy" --conserve > "$stem.dfy"
  cat "$stem.dfy" "$bench/stock.dfy" "$bench/tickets.dfy" "$scratch/additional.inc" > "$stem-current.dfy"
  cat "$stem-current.dfy" "$scratch/movement.inc" > "$stem-movement.dfy"
  check_model "$version-current"
done
check_model baseline-movement
check_model resell-movement 'postcondition could not be proved' 'ensures step(b,e).fulfilled'
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {judge} from "./04-bench/exp16-transfer/stock/cases.mjs";
import {mkdtempSync} from "node:fs";
for (const name of ["baseline","resell"]) {
  const app=await import(pathToFileURL(join(process.env.TMPDIR,name+".ts")));
  const dir=mkdtempSync(join(process.env.TMPDIR,name+"-"));
  const {ran,failures}=await judge(app,dir);
  console.log(name,ran,"scenarios,",failures.length,"failed",failures[0]??"");
  assert.equal(ran,8);
  assert.equal(Boolean(failures.length),name==="resell");
  const a={desk:1,order:1};
  const trace=[];
  for(const [op,payload] of [
    ["create",{initial:1}],
    ["reserve",{...a,units:1}],
    ["fulfil",a],
    ["reserve",{desk:2,order:1,units:1}]
  ]) {
    const client=app.createWarehouse({db:join(dir,"one.sqlite"),externals:{}});
    try {
      const b=app.warehouseViews.v1(client[op]("item",payload).state);
      trace.push([b.result,b.available,b.fulfilled,b.first.status,b.second.status]);
    } finally {await client.close()}
  }
  console.log(trace);
  assert.deepEqual(trace.map(r=>r[0]),["Ready","Held","Fulfilled",name==="resell"?"Held":"Short"]);
}
JS
```

## An early approval and a late one

Run the [documented Payout policy](../exp2-payout/README.md) and the [core example](../../README.md#what-can-we-prove) independently. The returned results have different scopes. Inspect the full logs for the open clock and text conditions and the abstract data choice at approval.

```sh
app=04-bench/exp2-payout
cp "$app/approval.gamma" "$app/payout.policy" "$scratch/"
cp "$app/payout.gamma" "$scratch/queue.gamma"
sed 's/defer Approve/ignore Approve/' "$app/payout.gamma" > "$scratch/drop.gamma"
for version in queue drop; do
  build_fixture "$version"
  stem="$scratch/$version"
  "$gamma" verify "$stem.gamma" --policy "$scratch/payout.policy" \
    --fixed-window Bank.bank_payout=6d --require Reach_can_issue_payment \
    --require Inv_payment_limit --require Reach_fifth_payment_request \
    --require Inv_prior_result_open --require Reach_retry_disputed > "$stem-tlc.log"
  head -7 "$stem-tlc.log"
  "$gamma" verify "$stem.gamma" --core --policy "$scratch/payout.policy" \
    --require Inv_payment_limit --require Reach_fifth_payment_request > "$stem-core.log"
  cat "$stem-core.log"
done
# Two more controls for the independent observer below.
sed '/^        Ok(token) => {$/,/^        }$/c\
        Ok(token) => enter Rejected("declined")
' "$scratch/queue.gamma" > "$scratch/refuse.gamma"
build_fixture refuse
mkdir -p "$scratch/changed"
cp "$scratch/queue.gamma" "$scratch/changed/queue.gamma"
sed 's/epoch > 0/epoch > 1/' "$scratch/approval.gamma" > "$scratch/changed/approval.gamma"
"$gamma" check "$scratch/changed/queue.gamma"
"$gamma" build "$scratch/changed/queue.gamma" "$scratch/changed.ts" --local
```

Hold the clock still. Claim both checks and deliver their successful replies using the actual attempt IDs and claim generations. Change only the position of the approval. Pump the runner to quiescence. Advance past the approval timeout to distinguish waiting from eventual rejection. For the separate host control use the original program throughout and change just the epoch in a simulated input adapter. The last two versions keep the original inputs. One rejects the valid result directly. The other changes the validator itself.

```sh
node --input-type=module <<'JS'
import {createRunner,SqliteGammaStore} from "./runtime/src/index.ts";
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
for(const name of ["queue","drop","host","refuse","changed"]) {
  const {payoutFlowMachine}=await import(pathToFileURL(join(process.env.TMPDIR,(name==="host"?"queue":name)+".ts")));
  for(const sequence of ["ABC","ACB","BAC","CAB","BCA","CBA"]) {
    let time=1000000, paid=0;
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>time});
    const r=createRunner(payoutFlowMachine,store,{
      execEmit(){},
      async execSend({kind,payload}) {
        assert.equal(kind,"Bank.bank_payout");
        assert.equal(payload.amount,120);
        assert.equal(payload.token.approver,"bob");
        paid++;
        return {tag:"Paid",value:"receipt"};
      }
    });
    try {
      r.create("p1",{req:"p1",amount:120});
      const claims=store.claimPendingOutbox("p1",time);
      assert.equal(claims.length,2);
      let approval;
      for(const op of sequence) {
        if(op==="A") {
          const input={who:"bob",sig:"sig:p1:bob",epoch:1};
          const payload=name==="host" ? {...input,epoch:0} : input;
          approval=r.dispatch("p1",{kind:"Approve",eventId:"A",payload});
          assert.equal(approval.accepted,true);
        } else {
          const name=op==="B" ? "Checks.run_budget" : "Checks.run_compliance";
          const {kind,attemptId,claimGen,payload}=claims.find(c=>c.kind===name);
          assert.equal(payload.amount,120);
          assert.ok(r.dispatch("p1",{kind:kind+"::Pass",attemptId,claimGen}).accepted);
        }
      }
      await r.pumpUntilQuiescent("p1");
      const phase=r.getState("p1").state.tag;
      time+=86400001;
      await r.pumpUntilQuiescent("p1");
      const state=r.getState("p1").state;
      console.log(name,sequence,approval.accepted,approval.deferred,phase,state.tag,paid);
      const missed=name==="host" || name==="changed" || (name==="drop" && !sequence.endsWith("A"));
      const expected=name==="refuse" ? {tag:"Rejected",value:"declined"}
                    : missed ? {tag:"Rejected",value:"approval_expired"} : {tag:"Paid",value:"receipt"};
      assert.deepEqual(state,expected);
      assert.equal(paid,expected.tag==="Paid"?1:0);
    }finally{store.close()}
  }
}
JS
```

## Compare with the old release

These are negative controls. Require the specific result as well as the exit status. A future verifier may legitimately produce a more informative result for the recursive example.

```sh
compare_fixture() {
  local rc=0 log="$scratch/review-$2.log"
  "$gamma" review "$scratch/$1.gamma" "$scratch/$2.gamma" --brief > "$log" 2>&1 || rc=$?
  cat "$log"
  test "$rc" = "$3"
  grep -q "^$4" "$log"
}
compare_fixture baseline resell 1 CHANGED
compare_fixture queue drop 1 INCOMPATIBLE
compare_fixture bins-reorder bins-inplace 2 UNVERIFIED
```

## Which answers can change?

This optional follow-up uses the same Bash session after Setup and Two answers to one shipment. It [checks the strength of the original proposal](strength.md) independently of any subsequent design edits. Z3 4.16.0 checked each observation by varying one field group at a time. The second calculation below supplies direct examples of alternatives, with all other fields fixed. Each run of the test driver opens fresh databases.

```sh
node --input-type=module <<'JS'
import {spawnSync} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {judge} from "./04-bench/exp16-transfer/stock/cases.mjs";
const {createWarehouse,warehouseViews}=await import(pathToFileURL(join(process.env.TMPDIR,"baseline.ts")));
const rows=[];
function capture(options) {
  const client=createWarehouse(options);
  const action=kind=>(id,e)=>{
    const before=warehouseViews.v1(client.get(id).state);
    const res=client[kind](id,e);
    rows.push({kind,e,before,after:warehouseViews.v1(res.state)});
    return res;
  };
  return {...client,reserve:action("reserve"),fulfil:action("fulfil"),cancel:action("cancel")};
}
const trial=await judge({createWarehouse:capture,warehouseViews},mkdtempSync(join(process.env.TMPDIR,"pairs-")));
assert.deepEqual(trial,{ran:8,failures:[]});

const tests=["observed","counts","answer","other"];
const checks=["proposal","movement","frame"];
const groups=["reserve","cancel","fulfil","all"];
const stats=Object.fromEntries(checks.map(c=>[c,Object.fromEntries(groups.map(g=>[g,[0,0,0,0]]))]));
let smt=`
(declare-const available Int)
(declare-const fulfilled Int)
(declare-const reply String)
(declare-const neighbor Int)
(define-fun nat ((n Int)) Bool (and (<= 0 n) (<= n 9007199254740991)))
(assert (and (nat available) (nat fulfilled) (nat neighbor)))
`;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const held=t=>t.status==="Held"?t.units:0;
const ticket=t=>[t.order,t.units,t.status];
const assertSMT=s=>{smt+="(assert "+s+")\n"};
for(const {before:b,after:a,e,kind} of rows) {
  const [key,other]=e.desk===1?["first","second"]:["second","first"];
  const prev=b[key], now=a[key], peer=a[other];
  const sum=b.available+b.fulfilled+held(b.first)+held(b.second);
  const same=[`(and (= available ${a.available}) (= fulfilled ${a.fulfilled}))`,
    `(= reply "${a.result}")`,`(= neighbor ${peer.order})`];
  smt+="(push)\n";
  assertSMT(`(= (+ available fulfilled ${held(now)} ${held(peer)}) ${sum})`);
  if(kind==="reserve" && e.order>prev.order) {
    if(prev.status==="Held") {
      assertSMT('(= reply "Busy")');
      assertSMT(equal(ticket(now),ticket(prev)));
    } else assertSMT(equal(ticket(now),[e.order,e.units,e.units<=b.available?"Held":"Short"]));
  }
  if(kind==="cancel" && e.order!==prev.order) {
    assertSMT('(= reply "Unknown")');
    assertSMT(equal(ticket(now),ticket(prev)));
    assertSMT(peer.units===b[other].units && peer.status===b[other].status);
    assertSMT(`(= neighbor ${b[other].order})`);
  }
  for(const condition of checks) {
    if(condition==="movement") {
      const shipped=kind==="fulfil" && e.order===prev.order && prev.status==="Held" ? prev.units : 0;
      assertSMT(`(= fulfilled ${b.fulfilled+shipped})`);
    }
    if(condition==="frame") {
      assertSMT(peer.units===b[other].units && peer.status===b[other].status);
      assertSMT(`(= neighbor ${b[other].order})`);
    }
    for(let t=0;t<tests.length;t++) {
      smt+="(push)\n";
      same.forEach((s,j)=>assertSMT(j+1===t?`(not ${s})`:s));
      smt+="(check-sat)\n(pop)\n";
    }
  }
  smt+="(pop)\n";
}
const z=spawnSync("z3",["-in"],{input:smt,encoding:"utf8",timeout:20000});
assert.equal(z.status,0,z.stdout+z.stderr);
const results=z.stdout.trim().split(/\s+/);
for(const {kind} of rows) for(const c of checks) for(let j=0;j<tests.length;j++) {
  const answer=results.shift();
  assert.ok(["sat","unsat"].includes(answer));
  if(j===0)assert.equal(answer,"sat");
  if(answer==="sat"){stats[c][kind][j]++;stats[c].all[j]++;}
}
assert.equal(results.length,0);
console.log(tests,stats);
assert.deepEqual(stats.proposal.all,[37,33,34,35]);
assert.deepEqual(stats.movement.all,[37,0,34,35]);
assert.deepEqual(stats.frame.all,[37,0,34,0]);
function permits({kind,e,before:b},a,rule) {
  const total=s=>s.available+s.fulfilled+held(s.first)+held(s.second);
  if(total(a)!==total(b))return false;
  const [d,other]=e.desk===1?["first","second"]:["second","first"];
  const p=b[d],q=a[d],same=(x,y)=>equal(ticket(x),ticket(y));
  if(kind==="reserve" && e.order>p.order) {
    if (p.status==="Held") {
      if(!same(p,q)||a.result!=="Busy")return false;
    } else {
      if(q.order!==e.order||q.units!==e.units)return false;
      if(q.status!==(b.available>=e.units?"Held":"Short"))return false;
    }
  }
  if(kind==="cancel" && e.order!==p.order &&
     (a.result!=="Unknown"||!same(a.first,b.first)||!same(a.second,b.second))) return false;
  if(rule!=="proposal" && a.fulfilled-b.fulfilled !==
    (kind==="fulfil"&&p.order===e.order&&p.status==="Held"?p.units:0))return false;
  return rule!=="frame"||same(a[other],b[other]);
}
const replay=structuredClone(stats);
for(const c of checks)for(const g of groups)replay[c][g].fill(0);
for(const r of rows) {
  const a=r.after, other=r.e.desk===1?"second":"first";
  const sum=a.available+a.fulfilled;
  const choices=[
    [a],
    Array.from({length:sum+1},(_,n)=>({...a,available:n,fulfilled:sum-n})).filter(b=>b.available!==a.available),
    [{...a,result:a.result==="Closed"?"Unknown":"Closed"}],
    [{...a,[other]:{...a[other],order:1+a[other].order}}]
  ];
  for(const c of checks) choices.forEach((cs,i)=>{
    if(cs.some(b=>permits(r,b,c))) {replay[c][r.kind][i]++;replay[c].all[i]++}
  });
}
assert.deepEqual(replay,stats);
console.log("Alternative examples agree with SMT by event and rule.");
JS
```

## Does the full record follow?

The [previous definitions](stock.dfy) and [selector](tickets.dfy) and the shipment rule above supply the meaning of total, selected and shipped. Here are the remaining definitions and proof statements. The calculation of `allows` never calls `step`. The initial check is independent of the input clauses.

```sh
cat > "$scratch/owner.inc" <<'DFY'
function target(e: Input): Desk {
  match e case Reserve(r) => r.desk case Cancel(c) => c.desk case Fulfil(f) => f.desk
}

function closing(t: Ticket, n: Order, action: string): string {
  if n != t.order then "Unknown"
  else if t.status == action then "Duplicate"
  else if t.status == "Held" then action else "Closed"
}

function answer(b: Inventory, e: Input): string {
  var t := selected(b,target(e));
  match e
  case Cancel(c) => closing(t,c.order,"Cancelled")
  case Fulfil(f) => closing(t,f.order,"Fulfilled")
  case Reserve(r) =>
    if r.order == t.order then (if r.units == t.units then "Duplicate" else "Conflict")
    else if r.order < t.order then "Stale"
    else if t.status == "Held" then "Busy"
    else if r.units <= b.available then "Held" else "Short"
}

function ticket(t: Ticket, e: Input, result: string): Ticket {
  match e
  case Reserve(r) => if result in {"Held","Short"} then Ticket(r.order,r.units,result) else t
  case Cancel(_) => if result == "Cancelled" then t.(status := result) else t
  case Fulfil(_) => if result == "Fulfilled" then t.(status := result) else t
}

predicate allows(b: Inventory, e: Input, a: Inventory) {
  var d := target(e);
  var other: Desk := if d == 1 then 2 else 1;
  a.result == answer(b,e) &&
  selected(a,d) == ticket(selected(b,d),e,a.result) &&
  selected(a,other) == selected(b,other) &&
  a.fulfilled == b.fulfilled + shipped(b,e) &&
  total(a) == total(b)
}

lemma beginning(n: G)
  ensures start(n) == Inventory(n,0,Ticket(0,0,"Empty"),Ticket(0,0,"Empty"),"Ready")
{}

lemma implements(b: Inventory, e: Input)
  requires total(b) <= Max
  ensures allows(b,e,step(b,e))
{
  conserve(b,e);
  movement(b,e);
  match e
  case Reserve(_) =>
  case Cancel(_) =>
  case Fulfil(_) =>
}

lemma uniqueOutcome(b: Inventory, e: Input, a: Inventory, other: Inventory)
  requires allows(b,e,a) && allows(b,e,other)
  ensures a == other
{
  assert a.first == other.first && a.second == other.second;
}
DFY
cat "$scratch/baseline-movement.dfy" "$scratch/owner.inc" > "$scratch/complete.dfy"
check_model complete

sed 's/"Conflict"/"Duplicate"/' "$scratch/baseline.gamma" > "$scratch/merged.gamma"
build_fixture merged
"$scratch/project" "$scratch/merged.gamma" "$bench/numbers.dfy" --conserve > "$scratch/merged.dfy"
cat "$scratch/merged.dfy" "$bench/stock.dfy" "$bench/tickets.dfy" \
  "$scratch/additional.inc" "$scratch/movement.inc" "$scratch/owner.inc" > "$scratch/frozen.dfy"
check_model frozen 'postcondition could not be proved' 'a.result == answer(b,e)'
sed 's/"Conflict"/"Duplicate"/' "$scratch/owner.inc" > "$scratch/changed.inc"
cat "$scratch/merged.dfy" "$bench/stock.dfy" "$bench/tickets.dfy" \
  "$scratch/additional.inc" "$scratch/movement.inc" "$scratch/changed.inc" > "$scratch/coedited.dfy"
check_model coedited
node --input-type=module <<'JS'
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {mkdtempSync} from "node:fs";
import assert from "node:assert/strict";
import {judge} from "./04-bench/exp16-transfer/stock/cases.mjs";
const app=await import(pathToFileURL(join(process.env.TMPDIR,"merged.ts")));
const dir=mkdtempSync(join(process.env.TMPDIR,"check-"));
const verdict=await judge(app,dir);
console.log(verdict);
assert.equal(verdict.failures.length,1);
assert.match(verdict.failures[0],/expected Conflict, observed Duplicate/);
JS
```

## What the observer can see

For the [Payout comparison](review.md#what-the-observer-can-see), run Setup and An early approval and a late one first. These commands use the checkout's TLC jar and its state dump format. The generated modules stay unchanged. The wrapper uses the action names of this version. In each fixture I checked that Approve branch 0 is the source `Ok` arm and branch 1 is `Err`. A change to arm ordering or to the number of flattened leaves needs a fresh check. The tests below would be unsafe as a general way to extract that correspondence.

```sh
for version in queue drop refuse; do
  d="$scratch/$version-observe"
  mkdir -p "$d"
  "$gamma" tla "$scratch/$version.gamma" "$d"
  (
    cd "$d"
    cat > Observer.tla <<'TLA'
---- MODULE Observer ----
EXTENDS PayoutFlow
VARIABLES order, turn, guard
Orders == {s \in [1..3 -> {"A","B","C"}] : {s[1],s[2],s[3]} = {"A","B","C"}}
Begin == Init /\ order \in Orders /\ turn = 1 /\ guard \in {"Open","Ok","Err"}
Budget == Step_Checking_Checks_run_budget__Pass_0
       \/ Step_Checking_Checks_run_budget__Pass_1
       \/ Step_Checking_Checks_run_budget__Pass_2
Compliance == Step_Checking_Checks_run_compliance__Pass_0
           \/ Step_Checking_Checks_run_compliance__Pass_1
           \/ Step_Checking_Checks_run_compliance__Pass_2
Handle(ok,err) == (guard # "Err" /\ ok) \/ (guard # "Ok" /\ err)
Direct == Handle(Step_WaitingApproval_Approve_0, Step_WaitingApproval_Approve_1)
TLA
    if grep -q '^Defer_Checking_Approve ==' PayoutFlow.tla; then
      cat >> Observer.tla <<'TLA'
Offer == Defer_Checking_Approve \/ Direct
Replay == Handle(Replay_WaitingApproval_Approve_0, Replay_WaitingApproval_Approve_1)
TLA
    else
      printf 'Offer == Direct\nReplay == FALSE\n' >> Observer.tla
    fi
    cat >> Observer.tla <<'TLA'
Input(e) == CASE e = "A" -> Offer [] e = "B" -> Budget [] OTHER -> Compliance
Service == CASE turn <= 3 -> Input(order[turn])
             [] turn = 4 -> Replay
             [] turn = 5 -> Step_Paying_Bank_bank_payout__Paid
             [] OTHER -> Step_WaitingApproval_ApprovalExpired
Run == IF turn = 7 THEN UNCHANGED <<order,turn,guard,vars>>
       ELSE /\ turn' = turn + 1 /\ UNCHANGED <<order,guard>>
            /\ IF ENABLED Service THEN Service ELSE UNCHANGED vars
Handled == turn = 7 => "Approve" \in seen
Honored == turn = 7 /\ guard = "Ok" => state = "Paid"
Weak == turn = 7 /\ guard = "Ok" /\ "Approve" \in seen => state = "Paid"
Unconstrained == turn = 7 /\ guard = "Open" => state = "Paid"
====
TLA
    printf 'INIT Begin\nNEXT Run\nINVARIANT TypeOK\n' > Observer.cfg
    tlc() {
      java -XX:+UseParallelGC -cp "$TLC_JAR" tlc2.TLC -workers 1 \
        -metadir model -noGenerateSpecTE "$@" Observer
    }
    tlc -dump reached > all.log
    grep 'distinct states' all.log
    python3 - "$version" <<'PY'
from pathlib import Path
from itertools import permutations
import re,sys
runs={}
for snapshot in Path("reached.dump").read_text().split("State ")[1:]:
    s=dict(re.findall(r'(\w+) = (.*)',snapshot))
    if s["turn"]!="7": continue
    key=s["guard"].strip('"'),"".join(re.findall(r'[ABC]',s["order"]))
    runs.setdefault(key,set()).add((s["state"].strip('"'),'"Approve"' in s["seen"]))
for g in ["Open","Ok","Err"]:
    for a in map("".join,permutations("ABC")):
        ignored=sys.argv[1]=="drop" and not a.endswith("A")
        expected=set()
        for r in (["Ok","Err"] if g=="Open" else [g]):
            paid=r=="Ok" and not ignored and sys.argv[1]!="refuse"
            expected.add(("Paid" if paid else "Rejected",not ignored))
        assert runs[g,a]==expected, (g,a,runs[g,a],expected)
assert len(runs)==18
PY
    for claim in Handled Weak Honored Unconstrained; do
      echo "INVARIANT $claim" | cat Observer.cfg - > "$claim.cfg"
      rc=0
      tlc -config "$claim.cfg" > "$claim.log" 2>&1 || rc=$?
      echo "$version $claim $rc"
      case "$version/$claim" in
        */Unconstrained|drop/Handled|drop/Honored|refuse/Weak|refuse/Honored)
          test "$rc" = 12
          grep -F "Invariant $claim is violated" "$claim.log" ;;
        *) test "$rc" = 0; grep -F 'No error has been found' "$claim.log" ;;
      esac
    done
  )
done
```

Check what the modified helper does, compare its exported model with the original and run two existing reviews. The generated model retains both choices at the validation site. The fixed `Ok` results above cannot be transferred to the changed helper.

```sh
"$gamma" tla "$scratch/changed/queue.gamma" "$scratch/changed"
for ext in tla cfg; do
  cmp "$scratch/queue-observe/PayoutFlow.$ext" "$scratch/changed/PayoutFlow.$ext"
done
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
for (const n of ["queue","drop","refuse","changed"]) {
  const {Approval}=await import(pathToFileURL(process.env.TMPDIR+"/"+n+".ts"));
  assert.equal(Approval.verify("p1","bob","sig:p1:bob",1).tag,n==="changed"?"Err":"Ok");
  assert.equal(Approval.verify("p1","bob","sig:p1:bob",0).tag,"Err");
}
JS
for name in changed refuse; do
  stem="$scratch/$name"
  if [ "$name" = changed ]; then stem="$stem/queue"; fi
  rc=0
  "$gamma" review "$scratch/queue.gamma" "$stem.gamma" --brief > "$scratch/$name-diff.log" 2>&1 || rc=$?
  test "$rc" = 1
  grep '^CHANGED' "$scratch/$name-diff.log"
  grep -F 'Only the previous version had Bank.bank_payout' "$scratch/$name-diff.log"
  rc=0
  "$gamma" verify "$stem.gamma" --core --policy "$scratch/payout.policy" \
    --require Inv_payment_limit --require Reach_fifth_payment_request > "$scratch/$name-gate.log" 2>&1 || rc=$?
  if [ "$name" = changed ]; then
    test "$rc" = 0
    grep 'MET requested checks' "$scratch/$name-gate.log"
  else
    test "$rc" = 1
    grep 'fifth_payment_request .* excluded' "$scratch/$name-gate.log"
  fi
done
```

## Who got the receipt?

After Setup, run the existing [23 histories](../exp8-outcomes/README.md#results-from-23-histories) and change only a copy of the two answers from the successful pair. The history runner stops some of its own child processes to simulate crashes.

```sh
node 04-bench/exp8-outcomes/histories.mjs "$TMPDIR/audit-runs"
node --input-type=module <<'JS'
import {audit} from "./04-bench/exp8-outcomes/audit.mjs";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const original=JSON.parse(readFileSync(process.env.TMPDIR+"/audit-runs/pair/evidence.json","utf8"));
assert.equal(audit(original).status,"matched");
const presented=structuredClone(original);
const [a,b]=presented.outcomes;
[a.receipt,b.receipt]=[b.receipt,a.receipt];
assert.deepEqual(presented.statement,original.statement);
const result=audit(presented);
console.log(result);
assert.deepEqual(result.problems.map(([reason])=>reason),["wrong-receipt","wrong-receipt"]);
assert.equal(audit(original).status,"matched");
JS
```

## When a count and a ticket change together

Run after [Setup](#setup), [Two shelves and a second search](#two-shelves-and-a-second-search), [Two answers to one shipment](#two-answers-to-one-shipment), [An early approval and a late one](#an-early-approval-and-a-late-one), [Compare with the old release](#compare-with-the-old-release) and [Does the full record follow?](#does-the-full-record-follow). The [paired histories](strength.md#can-we-fix-stock-without-specifying-every-answer) use a separate description of tickets. `permitted` never calls `step` and never inspects the previous or new reply. The helper `agree` selects the fields to compare. `obeys` connects the implementation to the rule. `stable` and `together` concern any two histories the rule permits. The test also keeps the earlier Busy and Unknown properties.

```sh
sed 's/stay Open(record(next, e.desk, old with { status: "Cancelled" }))/stay Open(book with { result: "Cancelled" })/' \
  "$scratch/baseline.gamma" > "$scratch/locked.gamma"
build_fixture locked
"$scratch/project" "$scratch/locked.gamma" "$bench/numbers.dfy" --conserve > "$scratch/locked.dfy"
sed -n '/^function target(/,/^}/p; /^lemma beginning(/,/^{}/p' "$scratch/owner.inc" > "$scratch/base.inc"
cat >> "$scratch/base.inc" <<'DFY'
lemma frame(b: Inventory, e: Input)
  requires total(b) <= Max
  ensures target(e) == 1 ==> step(b,e).second == b.second
  ensures target(e) == 2 ==> step(b,e).first == b.first
{
  match e
  case Reserve(_) =>
  case Cancel(_) =>
  case Fulfil(_) =>
}
DFY
cat > "$scratch/tickets-only.inc" <<'DFY'
function close(t: Ticket, n: Order, final: string): Ticket {
  if t.order == n && t.status == "Held" then t.(status := final) else t
}
function nextTicket(t: Ticket, available: G, e: Input): Ticket {
  match e
  case Reserve(r) =>
    if r.order > t.order && t.status != "Held"
    then Ticket(r.order,r.units,if r.units <= available then "Held" else "Short")
    else t
  case Cancel(c) => close(t,c.order,"Cancelled")
  case Fulfil(f) => close(t,f.order,"Fulfilled")
}
predicate permitted(b: Inventory, e: Input, a: Inventory) {
  var d := target(e);
  var peer: Desk := if d == 1 then 2 else 1;
  selected(a,d) == nextTicket(selected(b,d),b.available,e) &&
  selected(a,peer) == selected(b,peer) &&
  a.fulfilled == b.fulfilled + shipped(b,e) &&
  total(a) == total(b)
}
predicate agree(a: Inventory, b: Inventory) {
  a.available == b.available && a.fulfilled == b.fulfilled &&
  a.first == b.first && a.second == b.second
}
lemma obeys(b: Inventory, e: Input)
  requires total(b) <= Max
  ensures permitted(b,e,step(b,e))
{
  movement(b,e);
  conserve(b,e);
  frame(b,e);
  match e
  case Reserve(_) =>
  case Cancel(_) =>
  case Fulfil(_) =>
}
lemma stable(b: Inventory, c: Inventory, e: Input, a: Inventory, z: Inventory)
  requires agree(b,c) && permitted(b,e,a) && permitted(c,e,z)
  ensures agree(a,z)
{
  assert selected(b,target(e)) == selected(c,target(e));
  match e
  case Reserve(_) =>
  case Cancel(_) =>
  case Fulfil(_) =>
}
predicate history(starting: Inventory, es: seq<Input>, xs: seq<Inventory>)
  decreases |es|
{
  |es| == |xs| &&
  (|es| == 0 || (permitted(starting,es[0],xs[0]) && history(xs[0],es[1..],xs[1..])))
}
lemma together(b: Inventory, c: Inventory, es: seq<Input>, xs: seq<Inventory>, ys: seq<Inventory>)
  requires agree(b,c) && history(b,es,xs) && history(c,es,ys)
  ensures forall i | 0 <= i < |es| :: agree(xs[i],ys[i])
  decreases |es|
{
  if |es| != 0 {
    stable(b,c,es[0],xs[0],ys[0]);
    together(xs[0],ys[0],es[1..],xs[1..],ys[1..]);
    forall i | 0 <= i < |es|
      ensures agree(xs[i],ys[i])
    {
      if i > 0 {
        assert agree(xs[1..][i-1],ys[1..][i-1]);
      }
    }
  }
}
DFY
for version in locked baseline merged; do
  stem="$scratch/$version"
  cat "$stem.dfy" "$bench/stock.dfy" "$bench/tickets.dfy" "$scratch/additional.inc" \
    "$scratch/movement.inc" "$scratch/base.inc" > "$stem-base.dfy"
  cat "$stem-base.dfy" "$scratch/tickets-only.inc" > "$stem-data.dfy"
  check_model "$version-base"
done
check_model baseline-data
check_model merged-data
check_model locked-data 'postcondition could not be proved' 'selected(a,d) == nextTicket'
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {judge} from "./04-bench/exp16-transfer/stock/cases.mjs";
import {mkdtempSync} from "node:fs";
for(const name of ["baseline","locked","merged"]) {
  const app=await import(pathToFileURL(join(process.env.TMPDIR,name+".ts")));
  const dir=mkdtempSync(join(process.env.TMPDIR,"release-"));
  const {ran,failures}=await judge(app,dir);
  console.log(name,ran,failures.length,failures[0]);
  assert.equal(ran,8);
  assert.equal(failures.length,{baseline:0,locked:4,merged:1}[name]);
  const a={desk:1,order:1};
  const trace=[];
  for(const [op,payload] of [
    ["create",{initial:1}],
    ["reserve",{...a,units:1}],
    ["cancel",a],
    ["reserve",{desk:2,order:1,units:1}]
  ]) {
    const client=app.createWarehouse({db:join(dir,"one.sqlite"),externals:{}});
    try {
      const b=app.warehouseViews.v1(client[op]("item",payload).state);
      trace.push([b.result,b.available,b.first.status,b.second.status]);
    } finally {await client.close()}
  }
  console.log(trace);
  assert.deepEqual(trace[2],["Cancelled",name==="locked"?0:1,name==="locked"?"Held":"Cancelled","Empty"]);
  assert.equal(trace[3][0],name==="locked"?"Short":"Held");
}
JS
compare_fixture baseline locked 1 CHANGED
```
