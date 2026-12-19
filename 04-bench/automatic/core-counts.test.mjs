import assert from "node:assert/strict";
import { test } from "node:test";
import { checkKernel,transportMode,workerClaims } from "../../compiler/bin/core/kernel.mjs";
import { checkBounds,commandBounds,countInstance,deliveryInstance } from "../../compiler/bin/core/counts.mjs";

const operation = "Library.hold";
const table = (size,rows)=>({
  shape:{operations:[{operation}]},states:Array.from({length:size},()=>({})),
  moves:rows.map(([from,to,n])=>({from,to,marks:Array.from({length:n},(_,i)=>"send/"+i+"/"+operation)}))
});

// Independent finite search. A walk costing more than all edges combined
// must have repeated a positive edge. Its endpoints enclose a cycle.
function brute(size,rows) {
  const cutoff = rows.reduce((n,e)=>n+e[2],0);
  const seen = Array.from({length:size+1},()=>new Set());
  let best = 0;
  const queue = [[0,0]];
  for (const [at,n] of queue) {
    if (n > cutoff) return "cycle";
    if (seen[at].has(n)) continue;
    seen[at].add(n);
    best = Math.max(best,n);
    for (const [from,to,w] of rows) if (from === at) queue.push([to,n+w]);
  }
  return best;
}

test("all 19,683 directed three-cell graphs with absent, free or charged edges",()=>{
  for (let id=0;id<3**9;id++) {
    const rows = [[0,1,1]];
    for (let i=0,k=id;i<9;i++,k=Math.floor(k/3))
      if (k%3) rows.push([1+Math.floor(i/3),1+i%3,k%3-1]);
    const [r] = commandBounds(table(3,rows));
    assert.equal(r.limit ?? r.status,brute(3,rows),String(id));
  }
});

test("take the maximum across starts, charge multiplicity, skip unreachable loops and count local posts",()=>{
  const t = table(5,[[0,1,2],[0,2,1],[1,2,0],[2,1,0],[2,3,1],[1,3,2],[3,4,0],[5,5,2]]);
  t.shape.local = {operation:"Counter.request"};
  t.moves[4].marks.push("post/1/Counter.request","bad/settled","answer/0");
  const rows = commandBounds(t);
  assert.deepEqual(rows.map(r=>[r.kind,r.limit,r.path]),[["send",4,[1,6]],["post",1,[2,5]]]);
  assert.deepEqual(rows[0].rank,[0,2,2,4,4,null]);
  for (const edit of [
    x=>x.pop(),x=>x.reverse(),x=>x[0].limit++,x=>x[0].limit--,x=>x[0].rank[0]=1,
    x=>x[0].rank[1]=null,x=>x[0].rank[3]--,x=>x[0].path.pop(),x=>x[0].path=[6,1]
  ]) {
    const invalid = structuredClone(rows);
    edit(invalid);
    assert.throws(()=>checkBounds(t,invalid));
  }
  t.moves[0].marks.push("send/2/"+operation);
  assert.throws(()=>checkBounds(t,rows),/Uncovered/);
  t.moves[0].marks.push("send/3/Other.hold");
  assert.throws(()=>commandBounds(t),/Invalid command observation/);
});

test("a positive walk must be closed and connected to a valid start",()=>{
  const t = table(3,[[0,1,0],[1,2,1],[2,3,0],[3,1,0],[1,1,0]]);
  const [r] = commandBounds(t);
  assert.deepEqual([r.prefix,r.loop],[[1],[2,3,4]]);
  for (const change of [{prefix:[]},{loop:[]},{loop:[2,3]},{loop:[5]}])
    assert.throws(()=>checkBounds(t,[{...r,...change}]));
  const [empty] = commandBounds(table(1,[[0,1,0],[1,1,0]]));
  assert.equal(empty.limit,0);
  assert.deepEqual(empty.path,[]);
});

test("Lean checks every edge, including initial sends, merged regions and parallel steps",()=>{
  const t = table(6,[[0,1,2],[1,2,1],[1,2,0],[2,3,0],[3,2,0],[3,4,2],[4,5,0],[6,6,2]]);
  const [r] = commandBounds(t);
  assert.equal(r.limit,5);
  const certify = x=>checkKernel([countInstance(0,t,x)]);
  assert.equal(certify(r).theorems.at(-1).name,"Cost0.maximum");
  for (const edit of [
    x=>x.rank[1]=null,x=>x.limit--,x=>x.rank[3]--,x=>x.rank[0]=1,x=>x.rank[6]=0
  ]) {
    const wrong = structuredClone(r);
    edit(wrong);
    assert.throws(()=>certify(wrong),/Lean rejected the evidence/);
  }
  t.moves[0].marks.push("send/2/"+operation);
  assert.throws(()=>certify(r),/Lean rejected the evidence/);
  assert.throws(()=>certify({...r,limit:"5"}),/Invalid Lean/);
  assert.throws(()=>countInstance("0",t,r),/Invalid Lean/);
});

test("the worker proof needs a write and exactly this run's issue count",()=>{
  const t = table(2,[[0,1,1],[1,2,2]]);
  const [r] = commandBounds(t);
  const head = [workerClaims,countInstance(0,t,r)];
  const invoke = deliveryInstance(0,r.limit,"write");
  const read = deliveryInstance(0,r.limit,"read");
  const audit = proof=>checkKernel([...head,proof]).theorems;
  assert.equal(audit(invoke).at(-1).name,"Cost0.calls");
  assert.equal(audit(read).at(-1).name,"Cost0.settlements");
  assert.ok(!read.names.includes("Cost0.calls"));
  assert.throws(()=>deliveryInstance(0,3,"local"),/Invalid worker bound/);
  for (const source of [
    invoke.source.replace("false s.issued","true s.issued"),
    invoke.source.replace("false s.issued","false (s.issued+1)"),
    invoke.source.replace("callsMade ≤ 3","callsMade ≤ 2")
  ]) assert.throws(()=>audit({...invoke,source}),/Lean rejected/);
});

test("typed operations, executable validators and a decision table must agree on recovery mode",()=>{
  const read = {operation,mode:"read"};
  const layout = {operations:{[operation]:{...read}}};
  const shape = {operations:[{...read}]};
  const replySchema = {operations:[{...read}]};
  const unit = {p:{layout},countTable:{shape},input:{graph:{plan:{replySchema}}}};
  assert.equal(transportMode(unit,operation),"read");
  for (const o of [layout.operations[operation],shape.operations[0],replySchema.operations[0]]) {
    o.mode = "write";
    assert.throws(()=>transportMode(unit,operation),/Inconsistent operation mode/);
    o.mode = "read";
  }
  shape.operations.push({...read});
  assert.throws(()=>transportMode(unit,operation),/Inconsistent operation mode/);
});
