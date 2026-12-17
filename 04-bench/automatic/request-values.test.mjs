// No supplied properties, prior source or outcome file enters a review.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { requestValueLines } from "../../compiler/bin/model/request-values.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const payout = stripped("04-bench/exp2-payout/payout.gamma");
const changed = payout.replace("send Checks.run_compliance(req, amount,", "send Checks.run_compliance(req, 1,");

function review(t, source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-split-"));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  if (source.includes("./approval.gamma")) writeFileSync(join(dir,"approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  const file = join(dir,"main.gamma");
  writeFileSync(file, source);
  const result = invoke(dir, gamma, ["review","main.gamma","--out","out"]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(join(dir,"out/report.json")));
  assert.equal(report.status,"analyzed");
  return {file,evidence:report.evidence,text:result.stdout,short:brief(report)};
}

// Independently claim both checks and the subsequent payout. Choose fresh
// inputs and settle the checks in the opposite order to the exchange sample.
async function exercise(file, fixed) {
  const { bindings:{payoutFlowMachine:m} } = await compile(gamma,file);
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"check", nowMs:() => 0 });
  try {
    for (const amount of [1, 347]) {
      const req = "R"+amount;
      db.createInstance(m,req,{req,amount});
      const claim = () => db.claimPendingOutbox(req,0,m.protocol.command);
      const checks = claim();
      assert.deepEqual(checks.map(c=>[c.kind,c.payload]),[
        ["Checks.run_budget",{req,amount}], ["Checks.run_compliance",{req,amount:fixed ?? amount}],
      ]);
      for (const { kind,attemptId,claimGen } of checks.reverse())
        db.dispatchEvent(m,req,{kind:kind+"::Pass",attemptId,claimGen});
      db.dispatchEvent(m,req,{kind:"Approve",payload:{who:"J",sig:"sig:"+req+":J",epoch:1}});
      const [bank] = claim();
      assert.deepEqual([bank.kind,bank.payload.token.req,bank.payload.amount],["Bank.bank_payout",req,amount]);
    }
  } finally { db.close(); }
}

test("one settled request and the later write use different numbers for the same starting key", async t => {
  const base = review(t,payout);
  assert.deepEqual(requestValueLines(base.evidence),[]);
  await exercise(base.file);
  const {file,evidence:e,text,short} = review(t,changed);
  await exercise(file,1);
  const line = "SQLite replay · same start.req · Checks.run_compliance.amount = 1, then Bank.bank_payout.amount = 100 (start.amount).";
  assert.deepEqual(requestValueLines(e),[line]);

  for (const output of [text,short]) assert.ok(output.includes(line),output);
  for (const output of [base.text,base.short]) assert.ok(!output.includes(line));

  // Isolate a single exchange. No mixing the first request from one
  // fresh run with the write from another, even if their keys match.
  const row = e.currentExchanges.rows.find(r=>r.request==="Checks.run_compliance" && r.operation==="Bank.bank_payout");
  const run = row.pairs.flatMap(p=>[p.before,p.after]).find(x=>x.write.payload.amount===100);
  e.currentExchanges.rows = [{...row,example:run,pairs:[]}];
  assert.deepEqual(requestValueLines(e),[line]);
  for (const change of [
    x=>x.currentInduction.outgoing.proof.requires="unrelated",
    x=>x.currentInduction.status="contradicted",
    x=>x.currentExecutions.status="disagreement",
    x=>x.currentExchanges.program.digest="other build",
    x=>x.current.requestSources.truncated=true,
    x=>x.current.automatic.history=[],
    x=>x.currentInduction.outgoing.rows.forEach(r=>r.scope="handler"),
    x=>x.currentInduction.outgoing.rows.forEach(r=>r.facts.forEach(f=>f.shift=1)),
    (_,s)=>s.request.claimGen++,
    (_,s)=>s.request.atMs=s.write.atMs+1,
    (_,s)=>s.write.instanceId="other",
    (_,s)=>s.write.payload.token.req="other",
    (_,s)=>s.write.payload.amount=1,
    (_,s)=>s.write.payload.amount=222,
    (_,s)=>s.request.payload.amount=2,
    (x,s)=>{ x.currentExchanges.rows[0].example=undefined;
      x.currentExchanges.rows[0].pairs=[{before:{...s,write:null},after:{...s,request:null}}]; },
  ]) {
    const copy = structuredClone(e);
    change(copy,copy.currentExchanges.rows[0].example);
    assert.deepEqual(requestValueLines(copy),[],String(change));
  }
});

test("a two-sheet proof before a variable print run can be intentional", t => {
  const source = `
module Studio
version 1
external Press {
  send proof(job_id: String, sheets: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
  send batch(order_id: String, sheets: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Sampling Printing terminal Done }
machine Studio(ticket_no: String, batch_size: Int) uses Press {
  init() => { send Press.proof(ticket_no, 2, timeout: 1s) enter Sampling }
  state Sampling {
    on Press.proof::Ok => { send Press.batch(ticket_no, batch_size, timeout: 1s) enter Printing }
    on Press.proof::{TimedOut | UncertainCrash} => enter Done
  }
  state Printing { on Press.batch::{Ok | TimedOut | UncertainCrash} => enter Done }
}`;
  const lines = code => requestValueLines(review(t,code).evidence);
  assert.match(lines(source)[0],
    /^SQLite replay · same start\.ticket_no · Press\.proof\.sheets = 2, then Press\.batch\.sheets = -?\d+ \(start\.batch_size\)\.$/);
  assert.deepEqual(lines(source.replace("job_id: String, sheets","job_id: String, pages")),[]);
  assert.deepEqual(lines(source.replace("ticket_no: String","ticket_no: String, other: String")
    .replace("Press.batch(ticket_no","Press.batch(other")),[]);
  const reversed = source.replace("ticket_no, batch_size","ticket_no, 2").replace("proof(ticket_no, 2","proof(ticket_no, batch_size");
  assert.match(lines(reversed)[0], /Press\.proof\.sheets = -?\d+ \(start\.batch_size\), then Press\.batch\.sheets = 2\.$/);
});
