import assert from "node:assert/strict";
import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { induct, inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const limit = constants.MAX_STRING_LENGTH;
const trial = (expr,result="String",defs="") => `module Text
version 1
` + defs + `
states v1 { terminal End(` + result + `) }
machine Text(a: String, b: String, flag: Bool, n: Int) {
  init() => enter End(` + expr + `)
}`;

function setup(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-text-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,text);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return {dir,file,proof,sites:proof.evaluation.sites,plan:inductionPlan(gamma,file,proof.digest)};
}

function solve(input) {
  const r = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
  assert.equal(r.status,0,r.stderr+r.stdout);
  return r.stdout.trim();
}

test("UTF-16, repeated arguments and conditional choices agree with independent SQLite results",async t => {
  const helper = `fn phrase(a: String, b: String, flag: Bool) -> String {
  let part = "🍎" + a
  let pair = if flag { part + b } else { part + "♠" }
  pair + part
}`;
  const {dir,file,proof,sites,plan} = setup(t,trial("phrase(a, b, flag)","String",helper));
  const [site] = sites;
  assert.equal(site.status,"string-margin");
  const maxInput = Math.floor((limit - 5) / 3);
  assert.deepEqual(site.text,{fixed:5,copies:3,joins:4,limit,maxInput});
  // A size bound cannot give the joined contents a fixed identity.
  const {vars,routes}=plan.handlers[0], result=routes[0].updates.saved;
  const [id,pair,part]=plan.joins.find(([term])=>term===result);
  assert.equal(id,result);
  assert.deepEqual(plan.joins.find(([term])=>term===part),[part,String(plan.strings.indexOf("🍎")),vars["start.a"]]);
  assert.ok(plan.smt.includes("(define-fun "+pair+" () Int (ite "+vars["start.flag"]+" "));
  for (const op of ["=","distinct"]) {
    const same="("+op+" "+result+" "+vars["start.a"]+")";
    assert.equal(solve(plan.smt+"(assert (and "+plan.handlers[0].domain+" "+same+"))\n(check-sat)\n"),"sat");
  }
  const {bindings:{textMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"lengths",nowMs:()=>0});
  t.after(() => store.close());
  let count = 0;
  const names = ["","x","x\u0301","μ","🍎","😀abc"," ","a".repeat(33)];
  for (const a of names) for (const b of names) for (const flag of [false,true]) {
    const id = "row-" + count++;
    store.createInstance(m,id,{a,b,flag,n:0});
    const value = store.getState(id).state.value;
    assert.equal(value,"🍎" + a + (flag ? b : "♠") + "🍎" + a);
    assert.ok(value.length <= site.text.fixed + site.text.copies * Math.max(a.length,b.length));
  }
  assert.equal(count,128);
  const cert = readFileSync(join(dir,proof.evaluation.proof.file),"utf8");
  assert.equal(hash(cert),proof.evaluation.proof.digest);
  assert.equal(solve(cert),"unsat");
  assert.equal(solve(cert.replace("(* 3 " + maxInput + ")","(* 3 " + (maxInput + 1) + ")")),"sat");
  const lines = [];
  printInduction(proof,l => lines.push(l));
  assert.match(lines.join("\n"),/string length bound.*\n.*UTF-16/);
  // No huge string has to be allocated to exercise an impossible size.
  plan.handlers[0].sites[0].text.fixed = limit + 1;
  const tooLong = induct(plan).evaluation;
  assert.equal(tooLong.counts.unsupported,1);
  assert.equal(tooLong.proof,undefined);
});

test("a string size premise cannot conceal eager arithmetic or a clock boundary",async t => {
  const helper = `fn drop(a: String, n: Int) -> String {
  let ignored = n + 1
  "line:" + a
}`;
  const open = setup(t,trial("drop(a,n)","String",helper));
  assert.equal(open.sites[0].status,"open");
  const replay = await expressionReplay(gamma,open.file,open.proof);
  assert.equal(replay.status,"failed",replay.error);
  assert.equal(replay.firstFailure.trace[0].init.n,Number.MAX_SAFE_INTEGER);
  const {bindings:{textMachine:m}} = await compile(gamma,open.file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"error",nowMs:()=>0});
  t.after(() => store.close());
  assert.throws(() => store.createInstance(m,"bad",{a:"x",b:"",flag:false,n:Number.MAX_SAFE_INTEGER}),ArithmeticError);
  const mixed = setup(t,trial('if a + "!" == b { now + 2s } else { now }',"Instant"));
  const [joint] = mixed.sites;
  assert.equal(joint.status,"string-margin");
  assert.equal(joint.marginMs,2000);
  assert.equal(joint.text.maxInput,limit-1);
  const lit = setup(t,trial('"á" + "🍎"'));
  assert.equal(lit.sites[0].status,"proved");
  assert.equal(lit.sites[0].text.fixed,3);
  assert.equal(lit.sites[0].text.copies,0);
});

test("approval, task returns and a repeated message get separate environmental limits", t => {
  const rows = name => setup(t,stripped("04-bench/" + name + ".gamma")).sites
    .filter(s => s.status === "string-margin").map(s => [s.label,s.text.fixed,s.text.copies]);
  assert.deepEqual(rows("exp2-payout/payout"),[["let bh.check_id",7,1],["let ch.check_id",11,1],
    ["condition",5,2],["let key",7,1]]);
  assert.deepEqual(rows("exp6-first-use/rooms/main"),[["Returned",18,3],["Returned",18,3]]);
  assert.deepEqual(rows("exp7-pi/proposal"),[["Tools.finish.text",7,2],["Tools.receipt.text",7,2],["Tools.receipt.text",7,2]]);
});
