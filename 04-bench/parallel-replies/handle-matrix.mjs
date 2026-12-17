// Exhaust the seven binary choices of one two-handle machine. Keep the
// expected state as strings of A and B. No compiler representation is
// used to predict the effect of the next reply.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = subjects.find(s=>s.id==="returns/parallel").source.replace("code: second","code: first");
const names = ids=>ids.map(i=>"AB"[i]).join("");
const outcomes = new Map();
let nodes=0, edges=0, decisions=0, losses=0, exact=0, other=0, open=0;

async function check(file,mask) {
  const [first,second,reverse,retry,swap,close,fresh] = Array.from({length:7},(_,i)=>(mask>>i)&1);
  const app = source.replace("x.code","temp.code").replace("y.code","xy"[second]+".code")
    .replace("temp.code","xy"[first]+".code").replace("a: x, b: y",reverse ? "a: y, b: x" : "a: x, b: y")
    .replace(`close s.a
      send Desk.return_item(s.b.code, timeout: 3s)
      enter Second { current: s.b }`,`let last = s.${"ab"[fresh]}.code
      close s.${"ab"[close]}
      send Desk.return_item(last, timeout: 3s)
      enter Second { current: s.${"ab"[1-close]} }`)
    .replace("s.a.code, timeout: 3s)","s."+"ab"[retry]+".code, timeout: 3s)")
    .replace("stay First(s)",swap ? "stay First { a: s.b, b: s.a }" : "stay First(s)");
  writeFileSync(file,app);
  const batch = await writeBatches(gamma,file,inductionPlan(gamma,file).digest);
  const c = await batchControl(gamma,file,batch), g = c.handles;
  assert.equal(g?.status,"proved",JSON.stringify({mask,reason:c.reason??g?.reason}));
  const todo = new Map([[0,[reverse ? "BA" : "AB",names([first,second]),""]]]);
  const ending = new Set();
  for (const [at,[saved,queue,pairs]] of todo) {
    const n = g.nodes[at];
    nodes++;
    assert.equal(names(Object.values(n.saved)),saved);
    assert.equal(names(n.pending),queue);
    assert.equal(n.history.map(h=>names([h.answer,h.closed])).join(""),pairs);
    assert.equal(n.steps.length,3*queue.length);
    if (!saved) ending.add(pairs);
    for (let i=0;i<queue.length;i++) for (const reply of ["Filed","TimedOut","UncertainCrash"]) {
      const final = saved.length===1;
      let next;
      if (reply==="Filed") {
        const history = pairs+queue[i]+saved[final ? 0 : close];
        next = final ? ["","",history] : [saved[1-close],saved[fresh],history];
      } else {
        const left = queue.slice(0,i)+queue.slice(i+1);
        next = [swap ? [...saved].reverse().join("") : saved,left+saved[final ? 0 : retry],pairs];
      }
      const id = n.steps.find(e=>e.slot===i && e.reply===reply).to;
      if (todo.has(id)) assert.deepEqual(todo.get(id),next);
      else todo.set(id,next);
      edges++;
    }
  }
  assert.equal(todo.size,g.nodes.length);
  assert.ok(ending.size);
  const required = [0,1].filter(i=>[...ending].every(h=>h[0]==="AB"[i] || h[2]==="AB"[i]));
  const matched = [0,1].filter(i=>[...ending].every(h=>h.slice(0,2)==="AB"[i].repeat(2) || h.slice(2)==="AB"[i].repeat(2)));
  assert.deepEqual(g.required,required);
  assert.deepEqual(g.matched,matched);
  // Without a failure, enumerate which of the two initial writes got
  // the first reply. The handler ignores its identity.
  const firsts = names([first,second]), saved = reverse ? "BA" : "AB";
  const direct = [0,1].filter(i=>[...firsts].every(x=>
    (x===saved[close] && x==="AB"[i]) || (saved[fresh]===saved[1-close] && saved[fresh]==="AB"[i])));
  assert.deepEqual(g.withoutFailures.matched,direct);
  assert.deepEqual(g.lost,direct.filter(i=>!matched.includes(i)));
  losses+=Number(!!g.lost.length);
  if (g.lost.length) {
    const x = g.execution;
    if (x.status==="replayed") {
      if (x.samePath) exact++;
      else other++;
      let at=0, next=3, ids=[1,2];
      const calls = x.calls.map(c=>c.attemptId);
      for (const [i,{slot,reply}] of x.choices.entries()) {
        const [objects,live] = todo.get(at);
        const {attemptId} = x.trace[i+1].input.event;
        assert.equal(attemptId,ids[slot]);
        assert.ok(calls.includes(attemptId));
        if (i===x.atStep) {
          assert.equal(reply,"Filed");
          assert.equal(attemptId,x.attemptId);
          assert.equal(objects[objects.length===1 ? 0 : close],"AB"[x.closed]);
          assert.equal(live[slot],"AB"[x.source]);
          assert.notEqual(x.source,x.closed);
          assert.ok(g.lost.includes(x.closed));
        }
        ids = reply==="Filed" ? [] : ids.filter((_,j)=>j!==slot);
        at = g.nodes[at].steps.find(s=>s.slot===slot && s.reply===reply).to;
        if (todo.get(at)[0]) ids.push(next++);
      }
      assert.deepEqual(ids,[]);
      assert.equal(todo.get(at)[0],"");
    } else open++;
  }
  if (g.example) {
    const e = g.example.path[g.example.atStep];
    assert.notEqual(e.closed,e.source);
    if (g.lost.length) assert.ok(g.lost.includes(e.closed));
  } else assert.deepEqual(matched,[0,1]);
  const key = names(required)+"/"+names(matched);
  outcomes.set(key,(outcomes.get(key)??0)+1);
  decisions+=g.checkedDecisions;
}

const dir = mkdtempSync(join(import.meta.dirname,".matrix-"));
try {
  for (let mask=0;mask<128;mask++) await check(join(dir,"app.gamma"),mask);
  const result = {variants:128,nodes,edges,decisions,outcomes:Object.fromEntries(outcomes)};
  assert.deepEqual(result,{variants:128,nodes:1536,edges:4248,decisions:1280,
    outcomes:{"A/A":16,"/":88,"B/B":16,"B/":2,"A/":2,"AB/AB":4}});
  assert.deepEqual([losses,exact,other,open],[48,16,32,0]);
  console.log({...result,losses,exact,other,open});
} finally { rmSync(dir,{recursive:true,force:true}); }
