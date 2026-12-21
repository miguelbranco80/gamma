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
```

Hold the clock still. Claim both checks and deliver their successful replies using the actual attempt IDs and claim generations. Change only the position of the approval. Pump the runner to quiescence. Advance past the approval timeout to distinguish waiting from eventual rejection. For the separate host control use the original program throughout and change just the epoch in a simulated input adapter.

```sh
node --input-type=module <<'JS'
import {createRunner,SqliteGammaStore} from "./runtime/src/index.ts";
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
for(const name of ["queue","drop","host"]) {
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
      const missed=name==="host" || (name==="drop" && !sequence.endsWith("A"));
      assert.deepEqual(state,missed ? {tag:"Rejected",value:"approval_expired"} : {tag:"Paid",value:"receipt"});
      assert.equal(paid,missed?0:1);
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
