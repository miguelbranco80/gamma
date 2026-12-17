import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {checkCommit,finalCommit} from "../../compiler/bin/model/remote-commit.mjs";
import {foldProof} from "../../compiler/bin/model/remote-fold-proof.mjs";
import {foldLines} from "../../compiler/bin/model/remote-fold-text.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const cue=readFileSync(new URL("../exp10-cue-meter/original.gamma",import.meta.url),"utf8");
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
async function inspect(t,source=cue) {
  const {dir,file}=fixture(t,source);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,undefined,dir)));
  assert.equal(report.status,"analyzed",report.error);
  const [row]=checkedRemoteRules(report,report.digest);
  assert.ok(row);
  return {dir,file,row,report};
}

test("decisions show the ordered calculation instead of repeating four identical outcomes",t=>{
  const {dir,file}=fixture(t,cue);
  const output=execFileSync(gamma,["review",file,"--decisions","--out","audit"],
    {cwd:dir,encoding:"utf8",timeout:180000});
  assert.match(output,/Each runs once in arrival order/);
  assert.match(output,/frame = clamp\(frame \+ Jog.by, 0, length\)/);
  assert.match(output,/0 ≤ frame ≤ length/);
  assert.match(output,/Settled timer remains, due 300ms after the reply/);
  assert.doesNotMatch(output,/Final FIFO effects open|Seek then Jog/);
  const audit=JSON.parse(readFileSync(join(dir,"audit","report.json")));
  const [row]=checkedRemoteRules(audit.evidence.remoteRules,audit.evidence.remoteRules.digest);
  assert.equal(row.buffered.length,4);
  assert.equal(row.commit.extended.length,4);
});

test("every prefix has the advertised cursor, visit count and most recent alarm",async t=>{
  const {dir,row,report:{digest}}=await inspect(t);
  const {fold,graph,proof,extended}=row.commit;
  assert.equal(row.commit.status,"proved",row.commit.reason);
  assert.deepEqual(fold.fixed,["saved.length"]);
  const text=foldLines(row).join("\n");
  assert.match(text,/frame = clamp\(Seek.frame, 0, length\)/);
  assert.match(text,/frame = clamp\(frame \+ Jog.by, 0, length\)/);
  assert.match(text,/0 ≤ frame ≤ length/);
  assert.match(text,/Settled timer remains, due 300ms after the reply/);
  assert.equal(extended.length,4);
  const mixed=extended.find(t=>t.batch.before[0].kind==="Seek" && t.batch.before[1].kind==="Jog");
  const length=mixed.state.value.length;
  assert.equal(mixed.batch.before.length,8);
  assert.deepEqual(mixed.batch.order.slice(3).map(x=>x.next.value.frame),[0,0,length-1,length,length,length]);

  const script=readFileSync(join(dir,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.deepEqual(proof.expected,["sat","unsat","sat","unsat","sat","unsat","unsat"]);
  assert.deepEqual(solve(script),proof.expected);
  function counterexample(input) {
    assert.notEqual(input,script);
    assert.ok(solve(input).some((x,i)=>x==="sat" && proof.expected[i]==="unsat"));
  }
  // Disturb the mathematical recurrence, keeping the real handler terms.
  for (const change of [r=>r.values[0]=0,r=>r.entered=false]) {
    const copy=structuredClone(fold);
    change(copy.rules[2]);
    counterexample(foldProof(digest,row.claim,graph,copy).script);
  }
  counterexample(script.replace("(+ visits (ite (= mark (+ taken 1)) 1 0))","visits"));
  for (const change of [
    c=>c.extended.pop(), c=>c.extended[1].batch.order[1].next.value.frame++,
    c=>c.extended[0].batch.alarms[0].due++, c=>c.graph[0].routes[1].entered=false,
    c=>c.fold.facts.pop(), c=>c.fold.fixed.pop(), c=>delete c.fold
  ]) {
    const copy=structuredClone(row);
    change(copy.commit);
    assert.throws(()=>checkCommit(copy,digest));
  }
});

test("a delayed reply replays a long mixed inbox with one clock and a new timer on every entry",async t=>{
  const {file}=fixture(t,cue), {bindings:{cueMeterMachine:m}}=await compile(gamma,file);
  let now=101;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"worker",nowMs:()=>now});
  t.after(()=>db.close());
  const id="meter", length=33;
  db.createInstance(m,id,{take:"side-b"});
  const [read]=db.claimPendingOutbox(id,now,m.protocol.command);
  let frame=0;
  for (let i=0;i<113;i++) {
    now++;
    const position=i%5===0, frameOrDelta=position?i%47:(i%11-5)*3;
    const event=position?{kind:"Seek",payload:{frame:frameOrDelta}}:{kind:"Jog",payload:{by:frameOrDelta}};
    frame=Math.max(0,Math.min(length,position?frameOrDelta:frame+frameOrDelta));
    assert.ok(db.dispatchEvent(m,id,{...event,eventId:String(i)}).deferred);
  }
  now=1220;
  const result=db.dispatchEvent(m,id,{kind:"Audio.length::Known",attemptId:read.attemptId,
    claimGen:read.claimGen,payload:length});
  assert.deepEqual(result.state,{tag:"Editing",value:{frame,length}});
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n,0);
  const alarms=db.db.prepare("SELECT * FROM timers ORDER BY timer_id").all();
  assert.equal(alarms.length,114);
  assert.ok(alarms.every((a,i)=>a.due_at_ms===1520 && a.status===(i===113?"Active":"Cancelled")));
});

test("changing a caller changes the recurrence, bounds or alarm independently",async t=>{
  const seek="let frame = position(event.frame, cursor.length)";
  const {row}=await inspect(t,cue.replace(seek,"let frame = event.frame"));
  assert.equal(row.commit.status,"proved");
  assert.match(foldLines(row).join("\n"),/frame = Seek.frame/);
  assert.doesNotMatch(foldLines(row).join("\n"),/frame ≤ length/);
  assert.ok(row.commit.extended.some(t=>t.batch.order.some(d=>d.next.value.frame>d.next.value.length)));
  const edit=cue.replace("after 300ms","after 500ms")
    .replace(/(on Jog\(event\)[^}]+)enter Editing/,"$1stay Editing");
  const {row:changed}=await inspect(t,edit);
  assert.match(foldLines(changed).join("\n"),/Jog .*keep Settled/);
  assert.match(foldLines(changed).join("\n"),/due 500ms/);
  const jogs=changed.commit.extended.find(x=>x.batch.before.every(e=>e.kind==="Jog"));
  assert.equal(jogs.batch.alarms.length,1);
  assert.equal(jogs.timers[0].due,500);
});

test("a partial signed update cannot earn the uniform proof",async t=>{
  const {row}=await inspect(t,cue.replace("position(cursor.frame + event.by, cursor.length)","cursor.frame + event.by"));
  assert.equal(row.commit.status,"open");
  assert.match(row.commit.reason,/induction did not hold/);
  assert.deepEqual(foldLines(row),[]);
});

test("a changed projection cannot substitute its own rule for the SQLite examples",async t=>{
  const {file,row,report:{digest,bounds}}=await inspect(t);
  const plan=inductionPlan(gamma,file,digest,{events:true});
  const p=await enforcedProgram(gamma,file), fresh=await enforcedProgram(gamma,file,p);
  const reply=plan.handlers.find(h=>h.event===row.event);
  plan.handlers.find(h=>h.event==="Jog").routes[0].updates["saved.frame"]="0";
  await assert.rejects(finalCommit(plan,p,fresh,reply,row,{stores:0,decisions:0},bounds),RequestMismatch);
});

for (const damage of ["intermediate edit","retired timer"])
  test("a fault only on longer replays withdraws the report · "+damage,async t=>{
    const {file}=fixture(t,cue), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
    let changed=0;
    t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
      if (event.kind!=="Audio.length::Known" ||
          this.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n!==8)
        return dispatch.call(this,m,id,event,...args);
      const machine={...m,step(...args) {
        const out=m.step(...args);
        if (!changed && damage==="intermediate edit" && args[1].kind==="Seek") {
          changed++;
          return {...out,nextState:{tag:"Editing",value:{...out.nextState.value,frame:42}}};
        }
        return out;
      }};
      const result=dispatch.call(this,machine,id,event,...args);
      if (damage==="retired timer")
        changed+=this.db.prepare("UPDATE timers SET due_at_ms=due_at_ms+1 WHERE status='Cancelled'").run().changes;
      return result;
    });
    const report=await remoteRules(gamma,file);
    assert.ok(changed);
    assert.equal(report.status,"disagreement",report.error);
    assert.deepEqual(checkedRemoteRules(report,report.digest),[]);
  });

const palette=`module Palette
version 1
type Tone = Nat where self <= 255
type Pair { ink: Tone, paper: Tone }
event {
  Mix { tone: Tone }
  Rotate { next: Tone }
}
external Swatches {
  send readonly sample(id: String, timeout: Duration) -> Chosen(Pair) | TimedOut
}
states v1 { Loading Trying(Pair) terminal Selected(Pair) terminal Absent }
machine Palette(id: String) uses Swatches {
  init() => { send Swatches.sample(id, timeout: 1s) enter Loading }
  state Loading {
    defer Mix
    defer Rotate
    on Swatches.sample::Chosen(pair) => enter Trying(pair)
    on Swatches.sample::TimedOut => enter Absent
  }
  state Trying(colors) after 2s => Applied {
    on Mix(m) => enter Trying(colors with { ink: m.tone })
    on Rotate(r) => stay Trying(Pair { ink: colors.paper, paper: r.next })
    on Applied => enter Selected(colors)
  }
}
`;

test("a two-channel editor can keep its alarm and read the previous other channel",async t=>{
  const {row}=await inspect(t,palette);
  assert.equal(row.commit.status,"proved",row.commit.reason);
  assert.match(foldLines(row).join("\n"),/Rotate · ink = paper, paper = Rotate.next · keep Applied/);
  for (const {batch:{before,order,alarms}} of row.commit.extended) {
    let colors=order[0].input.payload;
    for (const [i,event] of before.entries()) {
      colors=event.kind==="Mix"?{...colors,ink:event.payload.tone}:{ink:colors.paper,paper:event.payload.next};
      assert.deepEqual(order[i+1].next.value,colors);
    }
    assert.equal(alarms.length,1+before.filter(x=>x.kind==="Mix").length);
  }
});
