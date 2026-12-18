// A retrospective experiment. Only fresh accepted SQLite decisions count.
// An SMT query pins each concrete decision to exactly one source exit.
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {join} from "node:path";
import {SqliteGammaStore,createRunner} from "../../runtime/src/index.ts";
import {requestPins} from "../../compiler/bin/model/event-requests.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {observed} from "../../compiler/bin/model/invariant-samples.mjs";
import {and} from "../../compiler/bin/model/induction-logic.mjs";
import {compile,same} from "../../compiler/bin/model/load.mjs";
import {query} from "../../compiler/bin/model/reply-result.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {observer} from "./loss-history-store.mjs";

const read=(x,k)=>k.split(".").reduce((v,p)=>v[p],x);
function replace(x,k,v) {
  const result=structuredClone(x),path=k.split("."),key=path.pop();
  const parent=path.reduce((v,p)=>v[p],result);
  assert.ok(Object.hasOwn(parent,key));
  assert.equal(typeof parent[key],typeof v);
  parent[key]=v;
  return result;
}
const different=x=>typeof x==="number"?x+1:typeof x==="boolean"?!x:x+"?";

function service(event,shared,mode) {
  const [op]=event.split("::");
  if (op.startsWith("Press.quote.")) return {
    init:{order:"job",due:100000,run:{artwork:"art",copies:100},budget:900},
    answer:q=>({...q,ticket:q.press+"-ticket",cents:100,ready:60000,expires:90000})
  };
  if (op.startsWith("Catalog.locate.")) {
    const init={cut:"film",english:"en",french:"fr"};
    return {init,answer:q=>({...q,file:init[op.split(".").at(-1)],at:mode==="far"?5000:20})};
  }
  if (op==="Directory.locate" || op==="Locker.history") {
    const init={parcel:"item",station:"desk"};
    const slot={...init,bay:"32",lease:shared?init.parcel:"pass"};
    if (op==="Directory.locate") return {init,answer:()=>({...slot,bay:mode==="bad"?"":slot.bay})};
    return {init,slot,write:"Locker.release",rounds:3,
      answer:q=>({slot:mode==="restore"?slot:q.slot,slip:mode==="bad"?"":"ok"})};
  }
  if (op==="Playout.lookup") {
    const init={station:"air",slot:"noon",window:60,daytime:true,airTime:120000};
    const cut={track:shared?init.slot:"brass",seconds:55,licence:"*",clean:true,canFade:false};
    return {init,cut,write:"Playout.queue",rounds:2,
      answer:q=>({...q,slot:mode==="restore"?init.slot:q.slot,track:mode==="bad"?"other":cut.track,seconds:55,fade:false})};
  }
  if (op==="Pool.stock" || op==="Pool.space") return {
    rounds:op==="Pool.space"?2:1,
    init:{transfer:"job",order:{origin:"Rigi",destination:"Aare",minimum:12,maximum:48}},
    answer:q=>({...q,crates:mode==="bad"?1:50,revision:"2"})
  };
  throw Error(op);
}

async function play(program,dir,event,shared,mode,stores,field,change) {
  const [operation,tag]=event.split("::");
  const {init,answer,write,slot,cut,rounds=1}=service(event,shared,mode);
  const entry=Object.keys(program.bindings).find(k=>k.endsWith("Machine"));
  const actual=program.bindings[entry],prefix=[],committed=[];
  let now=0,seen,claim,effects;
  const machine={...actual,step(...args) {
    const [prior,input,,clock,context]=args;
    const data=structuredClone({prior,input,clock,context});
    const result=actual.step(...args);
    if (input.kind===event) {
      assert.equal(seen,undefined);
      if (stores) {
        const {nextState,...rest}=result;
        effects=structuredClone(rest);
      }
      seen={...data,entered:result.entered,after:structuredClone(result.nextState)};
    } else if (!seen) prefix.push(data);
    return result;
  }};
  const path=join(mkdtempSync(join(dir,"case-")),"worker.sqlite");
  const watch=observer({...program,bindings:{...program.bindings,[entry]:machine}},"job");
  const store=new SqliteGammaStore({dbPath:path,bootId:"run",nowMs:()=>now,onTrace:x=>committed.push(x)});
  watch.watch(store);
  const runner=createRunner(machine,store,{execEmit:assert.fail,async execSend(c) {
    const {kind,payload:q}=c;
    if (kind===write) return {tag:"TimedOut"};
    if (kind==="Pool.stock" && operation==="Pool.space") return {tag:"Counted",value:{...q,crates:64,revision:"1"}};
    if (kind==="Directory.locate" && slot) return {tag:"Assigned",value:slot};
    const second=mode==="second" || mode==="far";
    if ((kind===operation)===second) await new Promise(r=>setImmediate(r));
    if (kind===operation) {
      assert.equal(claim,undefined);
      claim=structuredClone(c);
      if (mode==="late") now=20000;
      const value=answer(q);
      return {tag,value:field?replace(value,field,change):value};
    }
    if (kind.startsWith("Press.quote.")) return {tag:"Busy"};
    if (kind.startsWith("Catalog.locate.")) return {tag:"Found",value:{...q,file:init[kind.split(".").at(-1)],at:20}};
    throw Error(kind);
  }});
  try {
    runner.create("job",init);
    if (cut) {
      runner.dispatch("job",{kind:"Offer",payload:{cut}});
      runner.dispatch("job",{kind:"Take"});
    }
    for (let i=0;i<rounds;i++) {
      if (slot && i===1) runner.dispatch("job",{kind:"Scan",payload:{bay:slot.bay}});
      await runner.pump("job");
    }
  } finally {store.close();}
  assert.ok(claim,event+" / "+mode);
  const data=watch.snapshot(path);
  watch.inspect(data,write,write?"TimedOut":undefined);
  assert.deepEqual(data.handed.find(h=>h.command.attemptId===claim.attemptId).command,claim);
  if (!seen) {
    assert.equal(data.work.find(r=>r.attempt_id===claim.attemptId).status,"Cancelled");
    assert.ok(!data.delivered.some(d=>d.input.kind===event));
    return;
  }
  assert.deepEqual(data.delivered.find(d=>d.input.kind===event).input,seen.input);
  assert.deepEqual([seen.input.attemptId,seen.input.claimGen],[claim.attemptId,claim.claimGen]);
  const [step,extra]=committed.filter(s=>s.eventKind===event);
  assert.ok(step && !extra);
  assert.deepEqual([step.nowMs,step.stateTag,step.stateValue],[seen.clock,seen.after.tag,seen.after.value]);
  const history={init,prefix,claim,handed:data.handed,...seen};
  stores?.set(history,{path,data,effects});
  return history;
}

function schedules(event,shared) {
  if (event.startsWith("Press.")) return ["normal","late"];
  if (event.startsWith("Catalog.")) return ["normal","late","second","far"];
  if (event.startsWith("Pool.stock")) return ["normal"];
  if (shared) return ["normal","bad","restore"];
  return ["normal","bad"];
}

// The final field may differ. Everything before it, including the other
// inputs in the same reply, must agree. Post-decision data may diverge.
function checkPair(a,b,field) {
  const value=read(b.input.payload,field);
  assert.notEqual(value,read(a.input.payload,field));
  const prefix=({after,entered,...x})=>x;
  const expected=prefix(a);
  expected.input={...a.input,payload:replace(a.input.payload,field,value)};
  assert.deepEqual(expected,prefix(b));
}

function challenges({base,altered,field}) {
  for (const change of [
    x=>x.clock++,x=>x.input.kind="Other.call::Ready",x=>x.input.claimGen++,x=>x.input.attemptId++,
    x=>x.claim.instanceId="other",x=>x.claim.payload.extra=true,x=>x.prior.tag="Other",
    x=>x.prefix.push("extra"),x=>x.input.payload.extra=true,x=>x.input=base.input,
  ]) {
    const wrong=structuredClone(altered);
    change(wrong);
    assert.throws(()=>checkPair(base,wrong,field),assert.AssertionError);
  }
}

export async function exerciseEchoes(bin,file,digest,rows,dir,follow) {
  const stores=follow && new WeakMap();
  const plan=inductionPlan(bin,file,digest),program=await compile(bin,file);
  assert.equal(program.digest,digest);
  const histories=[],pairs=[],cancelled=[];
  for (const [event,group] of Map.groupBy(rows,r=>r.event)) {
    const collision=group.some(r=>r.result==="onlyIfEqual");
    for (const mode of schedules(event,collision)) {
      const shared=collision && mode!=="restore";
      const base=await play(program,dir,event,shared,mode,stores);
      if (!base) {cancelled.push([event,mode]);continue;}
      histories.push(base);
      for (const field of new Set(group.map(r=>r.field))) {
        const request=read(base.claim.payload,field);
        const choices=[request,different(request)];
        if (event==="Pool.stock::Counted") choices.push(base.init.order.destination);
        for (const change of choices) if (read(base.input.payload,field)!==change) {
          const altered=await play(program,dir,event,shared,mode,stores,field,change);
          checkPair(base,altered,field);
          assert.equal(read(altered.input.payload,field),change);
          histories.push(altered);
          pairs.push({base,altered,field});
        }
      }
    }
  }
  challenges(pairs[0]);
  let script=plan.smt;
  for (const x of histories) {
    const h=plan.handlers.find(h=>h.from===x.prior.tag && h.event===x.input.kind);
    const {decision}=requestPins(h,{...x,inputs:[{event:x.input,atMs:x.clock}]},[...plan.strings]);
    x.handler=h;
    for (const r of h.routes) script+=query(and([h.domain,h.valid,decision,r.when]));
  }
  const answers=solve(script,{bytes:4<<20}).split("\n");
  let i=0;
  for (const x of histories) {
    const matches=x.handler.routes.map((_,j)=>[j,answers[i++]]);
    assert.ok(matches.every(([,v])=>["sat","unsat"].includes(v)));
    const [one,more]=matches.filter(([,v])=>v==="sat");
    assert.ok(one && !more);
    x.route=one[0];
    const r=x.handler.routes[x.route];
    assert.deepEqual([r.to,r.entered],[x.after.tag,x.entered]);
  }
  assert.equal(i,answers.length);
  const stored=pairs.filter(p=>p.base.route===p.altered.route && !same(p.base.after,p.altered.after));
  const counts={histories:histories.length,cancelled:cancelled.length,pairs:pairs.length,
    checks:answers.length,observed:0,both:0,switched:0,
    storedDifferences:stored.length};
  for (const r of rows) {
    const relevant=x=>x.prior.tag===r.from && x.input.kind===r.event && x.route===r.route;
    const matches=histories.filter(relevant);
    if (r.result==="unreachable") {
      assert.equal(matches.length,0);
      assert.equal(r.exitChange,"unreachable");
      continue;
    }
    assert.ok(matches.length,JSON.stringify({file,r}));
    counts.observed++;
    const echo=x=>read(x.claim.payload,r.field)===read(x.input.payload,r.field);
    for (const x of matches) {
      const values={start:x.context,saved:x.prior.value};
      if (r.source) assert.equal(read(x.claim.payload,r.field),observed(values,r.source));
      if (r.requires) assert.equal(read(x.input.payload,r.field),observed(values,r.requires));
      if (r.result==="same") assert.ok(echo(x));
      if (r.result==="different") assert.ok(!echo(x));
    }
    // Each strict pair has exactly one echo and one mismatch. The two
    // collision cases additionally vary the launch or earlier reply.
    const trials=pairs.filter(p=>p.field===r.field && (relevant(p.base) || relevant(p.altered)));
    const contrasts=trials.filter(p=>echo(p.base)!==echo(p.altered));
    if (r.exitChange==="excluded") assert.ok(trials.every(p=>p.base.route===p.altered.route));
    else {
      assert.equal(r.exitChange,"open");
      assert.ok(contrasts.some(p=>p.base.route!==p.altered.route),JSON.stringify({file,r}));
      counts.switched++;
    }
    if (r.result==="onlyIfEqual") {
      assert.ok(matches.some(echo) && matches.some(x=>!echo(x)));
      continue;
    }
    if (r.result==="open") {
      assert.ok(contrasts.some(p=>p.base.route===p.altered.route),JSON.stringify({file,r}));
      counts.both++;
    }
  }
  if (follow) for (const pair of stored) await follow(program,pair,stores,dir);
  return counts;
}
