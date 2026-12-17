// node --test 04-bench/parallel-replies/replies.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runTlc, tlcSummary } from "../../compiler/tlc.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";
import { project } from "./model.mjs";
import { audit } from "./audit.mjs";

const root = resolve(import.meta.dirname,"../..");
const gamma = join(root,"compiler/bin/gamma");
const jar = resolve(process.env.TLC_JAR ?? join(root,"tools/tla2tools.jar"));
const read = file => readFileSync(join(import.meta.dirname,file),"utf8");
const model = read("Replies.tla");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const retry = "send Desk.return_item(s.a.code, timeout: 3s)";

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-replies-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function build(t,source) {
  const file=join(temp(t),"app.gamma");
  writeFileSync(file,source);
  return project(gamma,file);
}

function run(t,p,text=model,failure) {
  const cwd=temp(t);
  writeFileSync(join(cwd,"Decisions.tla"),p.decisions);
  writeFileSync(join(cwd,"Replies.tla"),text);
  writeFileSync(join(cwd,"Replies.cfg"),"SPECIFICATION Spec\nINVARIANT Bound\nPROPERTY EveryAttempt\n");
  const r=runTlc(["-XX:+UseParallelGC","-Xmx512m","-cp",jar,"tlc2.TLC","-workers","1",
    "-fp","0","-seed","1","-cleanup","-dump","dot,actionlabels","Control.dot","Replies.tla"],
    {cwd,encoding:"utf8",timeout:60000});
  assert.ifError(r.error);
  const log=r.stdout+r.stderr, result=tlcSummary(log,r.status);
  if (failure) {
    assert.equal(result.success,false);
    assert.match(log,failure);
    return;
  }
  assert.equal(result.success,true,log.slice(-1400));
  const counts = audit(p,readFileSync(join(cwd,"Control.dot"),"utf8"),result.states);
  const summary = log.split("\n").findLast(line=>line.includes(" distinct states found"));
  const generated = Number(summary.split(" ")[0].replaceAll(",",""));
  assert.equal(counts.edges+1+p.images[0][1].length,generated,"Every generated transition is accounted for");
  return counts;
}

const any = model.replace("WF_vars(Service)","WF_vars(Next)");
const violation = /Error: Temporal propert(y EveryAttempt was|ies were) violated/;
const condition = "[](watch # 0 => <> (watch=0))";

test("all slot choices, reply types and the surviving request agree with generated decisions", async t=>{
  for (const [source,count,edges] of [[returns,7,24],[read("../automatic/crates.gamma"),19,87]]) {
    const p=await build(t,source);
    const actual=run(t,p);
    assert.deepEqual([actual.images,actual.choices],[count,edges]);
    t.diagnostic(p.batch.operation+" · "+actual.images+" images, "+actual.choices+" choices, "+
      actual.states+" TLC states and "+actual.edges+" transitions with the attempt monitor");
    // Answering a younger request forever must not satisfy delivery.
    run(t,p,any,violation);
    // All attempts can settle without any successful replies.
    run(t,p,model.replace(condition,"<> (image[1] \\in Done)"),violation);

    // The production checker makes no claim that all initial bodies
    // should receive a reply before completion. Ask TLC anyway. Both
    // examples supply a counterexample independent of the chosen pair.
    const coverage = "(image[1] \\in Done => image[3]=1.."+p.batch.bodies.length+")";
    run(t,p,model.replace("Bound == ","Bound == "+coverage+" /\\ "),/Error: Invariant Bound is violated/);

    // Match both SQLite replays, including the observed close, without
    // identifying a handle by its value or guessing whom it should cover.
    const {batch:b,dictionary:d}=p;
    assert.deepEqual(b.pair.map(r=>r.unanswered.length),[0,1]);
    for (const path of b.pair) {
      let at=0;
      const live=b.nodes[0].pending.map((_,i)=>i+1);
      let next=live.length+1;
      for (const answer of path.answers) {
        const slot=live.indexOf(answer.event.attemptId);
        const step=b.nodes[at].steps.find(e=>e.slot===slot && b.operation+"::"+e.reply===answer.event.kind);
        const rule=p.rules.find(r=>r[0]===p.images[at][0] && r[1]===b.tags.indexOf(step.reply)+1);
        assert.deepEqual(d.commands[p.images[at][1][slot]-1].payload,answer.body);
        assert.deepEqual(d.closes[rule[5]-1],answer.closes);
        live.splice(slot,1);
        assert.deepEqual(step.entered?live.splice(0):[],answer.cancelled);
        for (const _ of rule[4]) live.push(next++);
        at=step.to;
      }
      assert.ok(b.nodes[at].done && !live.length);
    }
  }
});

test("entry can cancel the oldest without ever answering it",async t=>{
  const reset=returns.replace(retry+"\n      stay First",retry+"\n      "+
    retry.replace("s.a","s.b")+"\n      enter First");
  const p=await build(t,reset);
  run(t,p);
  const oldest=model.replace(condition,"[]<> (last[1]=1 \\/ image[1] \\in Done)");
  run(t,p,oldest,violation);
  // A stronger promise about the head would exclude a valid cycle.
  run(t,p,oldest.replace(" \\/ last'[3]=1",""));
});

test("the graph audit catches wrong retirement with equal occupancy and missing choices with identical bodies",async t=>{
  const p=await build(t,returns);
  const equal=await build(t,returns.replace("code: second","code: first"));
  assert.equal(equal.batch.bodies.length,1);
  run(t,equal);
  run(t,equal,any,violation);
  const swap=await build(t,returns.replace(retry,retry.replace("s.a.code","s.b.code")));
  run(t,swap);
  assert.throws(()=>run(t,{...p,decisions:swap.decisions}),/Unknown control image|Changed labelled choices/);
  for (const [input,mutant] of [
    [p,model.replace("SubSeq(q,1,i-1) \\o SubSeq(q,i+1","SubSeq(q,1,0) \\o SubSeq(q,2")],
    [equal,model.replace("r[1]=image[1]","i=1 /\\ r[1]=image[1]")],
    [p,model.replace("q[i],r[6]","q[1],r[6]")],
    [p,model.replace("billed = Len(q)","billed = 1")],
    [p,model.replace("ELSE billed+Len(fresh)","ELSE billed")],
  ]) assert.throws(()=>run(t,input,mutant),/Changed labelled choices|Changed initial images/);
  // Keep a cancelled sibling and a pending command survives at the end.
  run(t,p,model.replace("IF r[4]=1 THEN <<>> ELSE rest","rest"),/Error: Invariant Bound is violated/);
});

test("four requests can have two distinct launch bodies and four different commands",async t=>{
  const source=returns.replace("send Desk.return_item(y.code, timeout: 3s)",
    "$&\n    send Desk.return_item(x.code, timeout: 4s)\n    send Desk.return_item(y.code, timeout: 4s)");
  const p=await build(t,source);
  assert.deepEqual([p.batch.bodies.length,p.dictionary.commands.length],[2,4]);
  assert.equal(run(t,p).choices,186);
  const foreign=await build(t,returns.replace(retry,retry.replace("s.a.code",'"other"')));
  run(t,foreign); // later answer to a new body cannot credit a launch body
});

test("deadlock and unsupported programs stay visible",async t=>{
  const p=await build(t,returns.replace(retry,""));
  run(t,p,model,/Error: Deadlock reached/);
  const ignored=returns.replace("on Desk.return_item::{TimedOut | UncertainCrash}",
    "ignore Desk.return_item::TimedOut\n    on Desk.return_item::UncertainCrash");
  run(t,await build(t,ignored),model,/Error: Deadlock reached/);
  for (const [bad,reason] of [
    [returns.replace(retry,retry+" "+retry),/one replacement/],
    [returns.replace(retry,"let n = "+retry),/bind an attempt/],
    [returns.replace(retry+"\n      stay First(s)",
      "if first == first { "+retry+" stay First(s) } else { cancel 1 stay First(s) }"),/cancel by ID/],
    [returns.replace("code: second","code: first").replace("closes Loan","closes Loan(code)"),/keyed reply/],
    [returns.replace("Filed closes","Filed(String) closes").replaceAll("::Filed =>","::Filed(x) =>"),/unit answers/],
    [returns.replace("state First(s) {","state First(s) after 1s => Alarm { ignore Alarm"),/timer/],
  ]) await assert.rejects(build(t,bad),reason);
});
