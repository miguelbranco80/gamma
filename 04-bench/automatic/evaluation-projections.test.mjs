import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ProtocolError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const approval = stripped("04-bench/exp2-payout/approval.gamma");

function setup(t, text, library = approval) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-projection-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir, "main.gamma");
  writeFileSync(file, text);
  writeFileSync(join(dir, "approval.gamma"), library);
  const proof = sourceFacts(gamma,file);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return { file, sites:proof.evaluation.sites, plan:inductionPlan(gamma,file,proof.digest) };
}

test("a joined guard leaves payload fields available on the selected payout arm", t => {
  const { sites, plan } = setup(t, stripped("04-bench/exp2-payout/payout.gamma"));
  const status = label => sites.find(s => s.event === "Approve" && s.label === label)?.status;
  assert.equal(status("condition"),"string-margin");
  assert.equal(status("Bank.bank_payout.token.epoch"),"proved");
  assert.equal(status("Paying.token.epoch"),"proved");
  const h = plan.handlers.find(h => h.from === "WaitingApproval" && h.event === "Approve");
  const pay = h.routes.find(r => r.to === "Paying");
  const sent = pay.sends[0].fields;
  const x = h.vars;
  const can = question => {
    const input = plan.smt + "(assert (and " + [h.domain,h.valid,pay.when,question].join(" ") + "))\n(check-sat)\n";
    const r = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
    assert.equal(r.status,0,r.stderr+r.stdout);
    return r.stdout.trim();
  };
  for (const [name,field] of [["epoch","input.epoch"],["approver","input.who"],["req","start.req"]]) {
    for (const term of [sent["sent.token."+name],pay.updates["saved.token."+name]])
      assert.equal(can("(distinct " + term + " " + x[field] + ")"),"unsat");
  }
  assert.equal(can("(= " + x["input.epoch"] + " 0)"),"unsat");
  // The abstraction admits a physically incorrect signature. Its
  // equality tests on the incoming token say nothing about authenticity.
  assert.equal(can("(= " + x["input.sig"] + " " + x["start.req"] + ")"),"sat");
  const key=sent["sent.key"];
  assert.equal(key,pay.updates["saved.key"]);
  assert.deepEqual(plan.joins.find(([id])=>id===key),
    [key,String(plan.strings.indexOf("payout:")),x["start.req"]]);
  // The bare scalar query does not learn an equality or inequality
  // between the result of an append and its argument.
  for (const op of ["=","distinct"]) assert.equal(can("("+op+" "+key+" "+x["start.req"]+")"),"sat");
});

const desk = `module Desk
version 1
use "./approval.gamma"
states v1 { terminal Seen(ApprovalToken) terminal Missing }
machine Desk(req: String, who: String, sig: String, epoch: Nat) {
  init() => match Approval.verify(req,who,sig,epoch) {
    Ok(token) => enter Seen(token)
    Err(reason) => enter Missing
  }
}`;

test("computed text stays hidden through an alias and choice, a bad numeric payload stays visible", async t => {
  const branch = approval.replace("if sig == expected",`let name = if who == req { expected } else { req }
  if sig == expected`).replace("req: req,", "req: name,");
  for (const bad of [false,true]) {
    const lib = bad ? branch.replace("epoch: epoch }","epoch: epoch - 2 }") : branch;
    const { file, sites, plan } = setup(t,desk,lib);
    const route = plan.handlers[0].routes.find(r => r.to === "Seen");
    assert.equal(route.updates["saved.req"],undefined);
    assert.ok(route.updates["saved.approver"]);
    assert.equal(sites.find(s => s.label === "Seen.epoch").status,bad ? "open" : "proved");
    const { bindings:{ deskMachine:m } } = await compile(gamma,file);
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"approval",nowMs:()=>0});
    try {
      for (const who of ["A","R"]) for (const epoch of [0,1,2,17]) for (const valid of [true,false]) {
        const id = [who,epoch,valid].join("-");
        const sig = valid ? "sig:R:" + who : "bad";
        const create = () => db.createInstance(m,id,{req:"R",who,sig,epoch});
        if (bad && valid && epoch === 1) {
          assert.throws(create,ProtocolError);
          assert.equal(db.getState(id),null);
          continue;
        }
        create();
        const state = db.getState(id).state;
        if (valid && epoch > 0) assert.deepEqual(state.value,{req:who==="R" ? sig : "R",
          approver:who,epoch:epoch-(bad ? 2 : 0)});
        else assert.equal(state.tag,"Missing");
      }
    } finally { db.close(); }
  }
});
