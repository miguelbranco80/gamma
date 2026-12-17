// Expected readings and the concrete SQLite run are independent of the
// SMT translator. The certificate is also replayed and mutated directly.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { replyRegions, replyRegionLines } from "../../compiler/bin/model/reply-regions.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");

const radio=`module Link
version 1

type Signal { network: String, db: Int }
external Radio {
  send readonly measure(network: String, timeout: Duration) -> Read(Signal) | TimedOut
  send tune(network: String, timeout: Duration) -> Linked | TimedOut | UncertainCrash
}
states v1 {
  Listening
  Tuning
  terminal Foreign
  terminal Weak
  terminal Done
}
fn sufficient(power: Int, strict: Bool) -> Bool {
  if strict { power >= -50 } else { power >= -67 }
}
machine Link(target: String, strict: Bool) uses Radio {
  init() => {
    send Radio.measure(target, timeout: 1s)
    enter Listening
  }
  state Listening {
    on Radio.measure::TimedOut => enter Weak
    on Radio.measure::Read(signal) => {
      if signal.network != target {
        enter Foreign
      } else {
        if sufficient(signal.db, strict) {
          send Radio.tune(target, timeout: 1s)
          enter Tuning
        } else { enter Weak }
      }
    }
  }
  state Tuning {
    on Radio.tune::{Linked | TimedOut | UncertainCrash} => enter Done
  }
}
`;

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),"gamma-regions-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,"test.gamma");
  const analyze=(source,save=false)=>{
    writeFileSync(file,source);
    const report=replyRegions(gamma,file,undefined,save ? root : undefined);
    if (report) assert.equal(report.status,"analyzed",report.error);
    return report;
  };
  return {root,file,analyze};
}

function apply(claim,start,input) {
  const get=k=>k.split(".").reduce((v,f)=>v[f],{start,input});
  const bits=claim.tests.map(({a,b})=>get(a)===(b===true ? true : get(b)));
  const cases=claim.cases.filter(c=>c.bits.every((b,i)=>b===null || b===bits[i]));
  assert.equal(cases.length,1);
  const r=cases[0].bands.find(b=>b.through===undefined || get(claim.measure)<=b.through);
  return r.stop ?? r.queue;
}

async function receiver(t,file,report) {
  const {bindings:{linkMachine:m},digest}=await compile(gamma,file);
  assert.equal(report.digest,digest);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"radio",nowMs:()=>0});
  t.after(()=>store.close());
  let n=0;
  return (start,input)=>{
    const id=String(++n), claim=()=>store.claimPendingOutbox(id,0,m.protocol.command);
    store.createInstance(m,id,start);
    const [c]=claim();
    assert.equal(c.kind,"Radio.measure");
    const event={kind:"Radio.measure::Read",payload:input,attemptId:c.attemptId,claimGen:c.claimGen};
    assert.equal(store.dispatchEvent(m,id,event).accepted,true);
    const next=claim(), state=store.getState(id).state.tag;
    if (state==="Tuning") {
      assert.equal(next.length,1);
      return next[0].kind;
    }
    assert.equal(next.length,0);
    assert.ok(m.terminalTags.has(state));
    return state;
  };
}

// The independent matrix lists the first dB level that gets a connection.
// Such a number need not appear anywhere in the translated program.
test("signed cutoffs, equality, helper rewrites and two behavior changes",async t=>{
  const {file,analyze}=setup(t);
  let reference;
  for (const [source,strictMin,checkAll] of [
    [radio,-50,true],
    [radio.replace("power >= -50","power + 9 > -42").replace("power >= -67","-68 < power"),-50,true],
    [radio.replace("signal.network != target","!(target == signal.network)").replace("tune(target,","tune(signal.network,"),-50,true],
    [radio.replace("power >= -50","power > -50"),-49,true],
    [radio.replace("if signal.network","if strict && signal.network"),-50,false],
  ]) {
    const report=analyze(source);
    const [{status,claim,reason}]=report.rows;
    assert.equal(status,"proved",reason);
    reference ??= claim;
    const lines=replyRegionLines(report,report.digest,3);
    assert.equal(lines.length,checkAll ? 2 : 3);
    if (checkAll) assert.ok(lines[1].includes(`≤ (${strictMin-1} if start.strict=true, -68 otherwise)`));
    assert.match(lines[0],/If Radio.measure::Read commits in Listening/);
    assert.equal(lines.some(s=>s.includes("even if reply.network ≠ start.target")),!checkAll);
    if (strictMin===-50 && checkAll) assert.deepEqual(claim,reference);
    else assert.notDeepEqual(claim,reference);
    const run=await receiver(t,file,report);
    let changed=0,adapterFaults=0;
    for (const strict of [false,true]) for (const network of ["A","B"])
      for (const db of [-500,-68,-67,-66,-51,-50,-49,0,200]) {
        const start={target:"A",strict}, reading={network,db};
        const want=(checkAll||strict) && network==="B" ? "Foreign" :
          db<(strict ? strictMin : -67) ? "Weak" : "Radio.tune";
        assert.equal(apply(claim,start,reading),want);
        assert.equal(run(start,reading),want);
        if (apply(reference,start,reading)!==want) changed++;
        // A biased adapter changes exactly the low neighbor of each cutoff.
        if (run(start,{network,db:db+1})!==want) adapterFaults++;
      }
    assert.equal(changed,!checkAll ? 9 : strictMin===-49 ? 1 : 0);
    assert.equal(adapterFaults,checkAll ? 2 : 3);
  }
});

test("replay a full certificate and reject altered conclusions or scope",t=>{
  const {root,file,analyze}=setup(t);
  const report=analyze(radio,true);
  const [{proof}]=report.rows;
  const script=readFileSync(join(root,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.doesNotMatch(script,/minimize|maximize|get-objectives/);
  function replay(input) {
    const r=spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000});
    assert.equal(r.status,0,r.stderr);
    return r.stdout.trim().split(/\r?\n/);
  }
  assert.deepEqual(replay(script),["sat","sat","sat","sat","sat","unsat"]);
  assert.deepEqual(replay(script),proof.expected);
  assert.equal(replay(script.replaceAll("(- 68)","(- 69)")).at(-1),"sat");
  assert.equal(replay(script.replace("(or region2 region4)","(or region2)")).at(-1),"sat");
  assert.deepEqual(replyRegionLines(report,report.digest,1),[]);
  assert.deepEqual(replyRegionLines(report,"stale"),[]);
  for (const mutate of [
    row=>row.proof.expected.pop(),
    row=>row.status="open",
    row=>row.claim.cases[1].bands[0].through++,
    row=>row.claim.cases.pop(),
  ]) {
    const broken=structuredClone(report);
    mutate(broken.rows[0]);
    assert.deepEqual(replyRegionLines(broken,broken.digest),[]);
  }
  assert.equal(replyRegions(gamma,file,"stale").status,"unverified");
});

test("an isolated exception, unsupported exits and extra selectors cannot yield a partial law",t=>{
  const {analyze}=setup(t);
  const hole=analyze(radio.replace("if sufficient(","if signal.db != -13 && sufficient("));
  assert.equal(hole.rows[0].status,"open");
  assert.match(hole.rows[0].reason,/certify/);
  assert.deepEqual(replyRegionLines(hole,hole.digest),[]);
  assert.equal(analyze(radio.replace("enter Foreign","stay Listening")),undefined);
  assert.equal(analyze(radio.replace("db: Int","db: Int, noisy: Bool")
    .replace("if sufficient(","if !signal.noisy && sufficient(")),undefined);
});

test("a launch restriction does not turn a conditional law into a reachable example",t=>{
  const {analyze}=setup(t);
  const r=analyze(radio.replace("send Radio.measure(target","if strict { enter Weak } else { send Radio.measure(target")
    .replace("enter Listening","enter Listening }"));
  assert.equal(r.rows[0].status,"proved");
  const text=replyRegionLines(r,r.digest).join("\n");
  assert.match(text,/If .* commits/);
  assert.match(text,/strict=true/);
  assert.doesNotMatch(text,/reachable|feasible|observed|replayed/i);
  assert.match(r.assumptions,/No claim of admission, reachability/);
});

test("a warehouse request depends on the returned depot with no flag or integer",()=>{
  const file=resolve(import.meta.dirname,"../auto-holdout/supply/app.gamma");
  const r=replyRegions(gamma,file);
  const row=r.rows.find(x=>x.claim?.event==="Pool.stock::Counted");
  assert.equal(row.status,"proved");
  for (const depot of ["E","W",""]) {
    const dest=apply(row.claim,{order:{origin:"E"}},{depot});
    assert.equal(dest,depot==="E" ? "Pool.space" : "Stopped");
  }
  assert.match(replyRegionLines(r,r.digest).join("\n"),/reply.depot = start.order.origin → queue Pool.space/);
});

test("a wrong suggested minimum and unknown solver answers never publish a rule",t=>{
  const {root,analyze}=setup(t);
  const path=process.env.PATH;
  // Alter only the discovery result, leaving the proof solver intact.
  // Then repeat with an unresolved discovery and an unresolved proof.
  for (const [search,proof] of [
    ["z3 \"$@\" | sed 's/(- 67)/(- 69)/g'",'z3 "$@"'],
    ['echo unknown','z3 "$@"'],
    ['z3 "$@"','echo unknown'],
  ]) {
    writeFileSync(join(root,"z3"),`#!/bin/sh
PATH=\${PATH#*:}
query=$(cat)
case "$query" in
  *minimize*) printf '%s\\n' "$query" | ${search} ;;
  *) printf '%s\\n' "$query" | ${proof} ;;
esac
`,{mode:0o755});
    try {
      process.env.PATH=root+delimiter+path;
      const r=analyze(radio);
      assert.equal(r.rows[0].status,"open");
      assert.deepEqual(replyRegionLines(r,r.digest),[]);
    } finally {process.env.PATH=path;}
  }
});

test("an unrecorded numeric reply and a reply flag can each determine the sole new request",t=>{
  const {analyze}=setup(t);
  const bare=radio.replace("Read(Signal)","Read(Int)")
    .replace(/if signal.network != target [^]*?if sufficient\(signal.db, strict\)/,"if TEST")
    .replace("else { enter Weak }\n      }","else { enter Weak }");
  for (const [test,low] of [
    ["signal > 0",1],["signal + 17 >= 98",81],["signal >= -2912",-2912],
    ["signal > 9007199254740990",Number.MAX_SAFE_INTEGER],
  ]) {
    const r=analyze(bare.replace("TEST",test));
    assert.equal(r.rows[0].status,"proved",r.rows[0].reason);
    const {claim}=r.rows[0];
    assert.equal(apply(claim,{},low-1),"Weak");
    assert.equal(apply(claim,{},low),"Radio.tune");
  }
  const r=analyze(bare.replace("Read(Int)","Read(Bool)").replace("TEST","!signal"));
  assert.equal(r.rows[0].status,"proved");
  assert.equal(apply(r.rows[0].claim,{},true),"Weak");
  assert.equal(apply(r.rows[0].claim,{},false),"Radio.tune");
});

test("the CLI shows the exact limit and when the check of lot identity applies",t=>{
  const source=readFileSync(resolve(import.meta.dirname,"../grain/main.gamma"),"utf8");
  for (const [text,limit,partial] of [
    [source,120,false],
    [source.replace("wet <= 120","wet < 120"),119,false],
    [source.replace("if sample.lot != lot","if seed && sample.lot != lot"),120,true],
  ]) {
    const dir=mkdtempSync(join(tmpdir(),"gamma-lab-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    writeFileSync(join(dir,"main.gamma"),text);
    const run=spawnSync(gamma,["review","main.gamma","--out","audit","--brief"],{
      cwd:dir,encoding:"utf8",timeout:95000
    });
    assert.ifError(run.error);
    assert.equal(run.status,0,run.stdout+run.stderr);
    const {evidence}=JSON.parse(readFileSync(join(dir,"audit/report.json")));
    const lines=replyRegionLines(evidence.replyRegions,evidence.currentExecutions.program.digest,3);
    assert.equal(lines.length,partial ? 3 : 2);
    for (const line of lines) assert(run.stdout.includes("  "+line+"\n"),run.stdout);
    assert(lines[0].includes("If Lab.test::Measured commits in Sampling, reply.lot ≠ start.lot"));
    if (partial) {
      assert(lines[0].endsWith("and start.seed=true → stop at Hold."),lines);
      assert(lines[1].includes("start.seed=false, even if reply.lot ≠ start.lot"),lines);
      assert(lines[2].includes("reply.tenths ≤ "+limit+" → queue Yard.reserve"),lines);
    } else {
      assert(lines[0].endsWith("reply.lot ≠ start.lot → stop at Hold."),lines);
      assert(lines[1].includes("("+limit+" if start.seed=true, 140 otherwise) → queue Yard.reserve"),lines);
    }
  }
});
