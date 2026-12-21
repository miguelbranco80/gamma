import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { checkedInductionPlan,inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { proveLoss } from "../../compiler/bin/model/loss-proof.mjs";
import { schedules } from "../auto-holdout/supply/schedules.mjs";
import { play } from "../auto-holdout/supply/sqlite.mjs";
import { invoke } from "./bare.mjs";
import { gamma } from "./recovery-fixture.mjs";

const source = readFileSync(join(import.meta.dirname,"../auto-holdout/supply/app.gamma"),"utf8")
  .replace("Pool.receipt(move.transfer,", "Pool.receipt(move.origin,");
const links = (p,direct) => p.rows.find(r=>r.operation==="Pool.receipt" && r.direct===direct).fields[0].equal;

function subject(t,text=source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-lookup-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,text);
  return {dir,file};
}

test("the first lookup keeps the transfer ID even when a later poll asks for the depot", async t=>{
  const {dir,file} = subject(t);
  const result = invoke(dir,gamma,["review","app.gamma","--out","review"]);
  assert.equal(result.status,0,result.stderr);
  const report = JSON.parse(readFileSync(join(dir,"review/report.json")));
  const {evidence:e} = report;
  // The earlier read has a valid table too. It cannot split or displace
  // the two different equalities that describe the lookup and the poll.
  assert(e.replyRegions.rows.some(r=>r.status==="proved" && r.claim.event==="Pool.stock::Counted"));

  assert.match(brief(report),/At loss, if queued, Pool\.receipt\.transfer equals Pool\.move\.load\.transfer\.\n  Later after loss, if queued, Pool\.receipt\.transfer equals Pool\.move\.load\.origin\./);
  assert.deepEqual(links(e.afterLoss,true),[{from:"load.transfer",via:"stable-expression",term:["arg","transfer"]}]);
  assert.deepEqual(links(e.afterLoss,false),[{from:"load.origin",via:"induction"}]);
  const {bindings,digest} = await compile(gamma,file);
  for (const r of [e.receiptPaths,e.reopenedReceipts]) {
    assert.equal(r.status,"sampled",r.error);
    const [s] = r.samples, [row] = r.agreement.rows;
    assert.equal(s.matching[0].write,"load.transfer");
    assert.equal(s.recovered.history.read.payload.transfer,s.write.payload.load.transfer);
    assert.equal(row.status,"proved");
    assert.equal(row.proof.build,digest);
    const script = join(dir,"review/current",row.proof.file);
    assert.equal(hash(readFileSync(script)),row.proof.digest);
    assert.deepEqual(invoke(dir,"z3",[script]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
  }

  // A real pending reply and a timer force the later poll. The independent
  // recipient already committed the transfer and still cannot find it by depot.
  const trial = schedules.find(s=>s.name==="late commit");
  const seen = await Array.fromAsync(play(bindings,structuredClone(trial.input),trial.steps.map(s=>s.action),dir));
  const reads = seen.flatMap(s=>s.calls).filter(([op])=>op==="receipt").map(([,q])=>q.transfer);
  assert.deepEqual(reads,["X-286","Rigi","Rigi"]);
  assert.deepEqual(seen.at(-1).rows,trial.steps.at(-1).expected.rows);
  assert.equal(seen.at(-1).status.phase,"waiting");
});

test("a different loss handler, alternate branch or omitted argument cannot prove a common first key", t=>{
  const plan = text=>inductionPlan(gamma,subject(t,text).file);
  const different = "send Pool.receipt(order.origin, timeout: 5s) enter Checking(move)";
  const split = source.replace("on Pool.move::{TimedOut | UncertainCrash} => {",
    "on Pool.move::UncertainCrash => { " + different + " }\n    on Pool.move::TimedOut => {");
  const right = "send Pool.receipt(transfer, timeout: 5s)\n      enter Checking(move)";
  const branch = source.replace(right,'if transfer == "rare" { ' + different + ' } else { ' + right + ' }');
  function omit(p) {
    const lost=p.handlers.find(h=>h.event==="Pool.move::UncertainCrash");
    const fields=lost.routes[0].sends[0].fields;
    assert.ok(Object.hasOwn(fields,"sent.transfer"));
    delete fields["sent.transfer"];
  }
  const file=subject(t,source).file;
  const stale=inductionPlan(gamma,file);
  omit(stale);
  assert.throws(()=>proveLoss(stale),/Decision coverage mismatch/);
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  omit(raw);
  for (const p of [plan(split),plan(branch),checkedInductionPlan(raw,stale.digest)])
    assert.deepEqual(links(proveLoss(p),true),[]);
});
