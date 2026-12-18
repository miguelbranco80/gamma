import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { textAssemblies, assemblyMessages } from "../../compiler/bin/model/text-assemblies.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

function source(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-assembly-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,text);
  return file;
}

async function inspect(file) {
  const out = file + ".report";
  const run = invoke(tmpdir(),gamma,["verify",file,"--automatic","--json","--out",out]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const report = JSON.parse(run.stdout);
  const result = await crosscheck(gamma,file,out);
  assert.equal(result.status,"sampled",result.error);
  const values = result.textAssemblies;
  if (values) assert.equal(values.status,"analyzed",values.error);
  return {report,values};
}

test("Lean checks the single-argument and two-input algebra without axioms", () => {
  const bundled = resolve(import.meta.dirname,"../../tools/lean-4.22.0/bin/lean");
  const lean = process.env.LEAN ?? (existsSync(bundled) ? bundled : "lean");
  const r = spawnSync(lean,["-DwarningAsError=true",resolve(import.meta.dirname,"TextAssembly.lean")],
    { encoding:"utf8",timeout:20000 });
  assert.ifError(r.error);
  assert.equal(r.status,0,r.stderr+r.stdout);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/),["normalize","regroup","removePrefix","removeSuffix","oneInput","twoInputs"]
    .map(s => "'TextAssembly." + s + "' does not depend on any axioms"));
});

test("a prefix, suffix or repetition of one immutable argument identifies that argument",async t => {
  const file = source(t,stripped("04-bench/exp2-payout/payout.gamma"));
  writeFileSync(join(dirname(file),"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const {values} = await inspect(file);
  assert.equal(values.runs,0);
  assert.deepEqual(values.rows.map(s => s.field),["Bank.bank_lookup.key","Bank.bank_payout.key",
    "Checks.cancel_budget.checkId","Checks.cancel_compliance.checkId"]);
  for (const r of values.rows) {
    assert.equal(r.status,"identifies");
    assert.deepEqual(r.argument,["req"]);
    assert.equal(r.copies,1);
  }
  const repeated = source(t,pair('left + ":" + left'));
  const {values:q,report} = await inspect(repeated);
  assert.equal(q.rows[0].status,"identifies");
  assert.equal(q.rows[0].copies,2);
  const names = ["",":","A",":A","A:",":A:","🍎","🍎:","x\u0301"];
  const m = (await compile(gamma,repeated)).bindings.labelMachine;
  const keys = new Set();
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"labels",nowMs:()=>0});
  t.after(() => db.close());
  for (const [i,left] of names.entries()) {
    const id = "receipt-" + i;
    db.createInstance(m,id,{left,right:"ignored"});
    const [call] = db.claimPendingOutbox(id,0,m.protocol.command);
    assert.equal(call.payload.label,left + ":" + left);
    keys.add(call.payload.label);
  }
  assert.equal(keys.size,names.length);
  const f = report.requestSources.fields.find(f => f.joined);
  f.joined = ["+",["arg","right"],["arg","right"]];
  assert.equal((await textAssemblies(report).replay()).rows[0].status,"open");
  f.joined = f.term = ["+",["arg","left"],["int",2]];
  assert.equal((await textAssemblies(report).replay()).rows[0].status,"open");
});

const pair = expr => `module Label
version 1
external Board { send show(label: String, source: String, timeout: Duration) -> Displayed | TimedOut | UncertainCrash }
states v1 { Sending terminal Done }
machine Label(left: String, right: String) uses Board {
  init() => { send Board.show(` + expr + `,left,timeout: 2s) enter Sending }
  state Sending {
    on Board.show::{Displayed | TimedOut | UncertainCrash} => enter Done
  }
}`;

test("the field can agree even when the request differs, and a rejected pair gives no witness",async t => {
  const code = pair('left + " :: " + right');
  const file = source(t,code);
  const {values,report} = await inspect(file);
  const [row] = values.rows;
  assert.equal(row.status,"shared");
  assert.equal(row.witness.value,"A :: B :: C");
  assert.equal(row.witness.samePayload,false);
  assert.deepEqual(row.witness.runs.map(r => r.call.payload.source),["A","A :: B"]);
  assert.match(assemblyMessages(values)[0],/Other request fields differed/);

  const command = {kind:"Board.show",attemptId:1};
  const stale = textAssemblies(report);
  stale.observe({commands:[command],frame:{pending:[command]}},[{atMs:0,init:{left:"x",right:"y"}}]);
  const live = await stale.replay(gamma,file,(await compile(gamma,file)).digest);
  assert.equal(live.rows[0].status,"shared");
  const r = await stale.replay(gamma,file,"old");
  assert.equal(r.status,"unverified");
  assert.equal(r.rows[0].witness,undefined);
  assert.equal(live.rows[0].status,"shared");

  const guarded = await inspect(source(t,code + '\ncontract { enforce first on Board.show(label,source) => source == "A" }'));
  assert.ok(guarded.values.runs >= 2);
  assert.equal(guarded.values.rows[0].status,"open");
  assert.equal(guarded.values.rows[0].witness,undefined);
});

test("Pi sends the same text for different reviewed items even after a timeout",async t => {
  const file = source(t,stripped("04-bench/exp7-pi/proposal.gamma"));
  const run = invoke(tmpdir(),gamma,["review",file,"--json"]);
  assert.equal(run.status,0,run.stderr+run.stdout.slice(0,300));
  const r = JSON.parse(run.stdout);
  assert.equal(r.status,"analyzed");
  const evidence = r.evidence.currentExecutions.textAssemblies;
  assert.deepEqual(evidence.rows.map(s => s.field),["Tools.finish.text","Tools.receipt.text"]);
  assert.match(assemblyMessages(evidence)[0],/Tools.finish.text, Tools.receipt.text/);
  for (const row of evidence.rows) {
    assert.equal(row.status,"shared");
    assert.equal(row.witness.samePayload,true);
    assert.equal(row.witness.sameOtherRequests,true);
    assert.deepEqual(row.witness.inputs,[["A","B,C"],["A,B","C"]]);
  }

  // Repeated responses could refer to different occurrences. Do not
  // splice one witness out of two answers just because their tags agree.
  const t0 = structuredClone(evidence.rows[0].witness.runs[0].inputs);
  const at = t0.findIndex(t => t.event?.kind === "Tools.review::Checked");
  assert.ok(at > 0);
  t0.splice(at,0,structuredClone(t0[at]));
  const sampler = textAssemblies(r.evidence.current);
  const command = {kind:"Tools.finish",attemptId:3};
  sampler.observe({commands:[command],frame:{pending:[command]}},t0);
  const ambiguous = await sampler.replay();
  assert.equal(ambiguous.status,"analyzed");
  assert.equal(ambiguous.runs,0);
  assert.ok(ambiguous.rows.every(s => s.status === "open"));

  // Execute independently of the sampler and its proposed histories.
  const m = (await compile(gamma,file)).bindings.proposalMachine;
  for (const [first,second] of [["A","B,C"],["A,B","C"]]) {
    let clock = 0;
    const store = new SqliteGammaStore({dbPath:":memory:",bootId:"audit",nowMs:()=>clock});
    try {
      const dispatch = e => store.dispatchEvent(m,"sample",e);
      const take = kind => {
        const [c] = store.claimPendingOutbox("sample",clock,m.protocol.command);
        assert.equal(c.kind,kind);
        return c;
      };
      const answer = ({kind,attemptId,claimGen},tag,payload) => dispatch({kind:kind+"::"+tag,attemptId,claimGen,payload});
      store.createInstance(m,"sample",{id:"pi-8"});
      answer(take("Tools.begin"),"Saved");
      answer(take("Tools.review"),"Checked",{first,second});
      dispatch({kind:"Approve"});
      clock = 30;
      const [timer] = store.findDueTimers("sample",clock);
      dispatch({kind:timer.name,timerId:timer.timerId,payload:{at:clock}});
      const write = take("Tools.finish");
      assert.deepEqual(write.payload,{id:"pi-8",text:"after:A,B,C"});
      clock += 5000;
      answer(write,"TimedOut");
      assert.deepEqual(take("Tools.receipt").payload,write.payload);
      assert.deepEqual(store.getState("sample").state.value,{first,second});
    } finally { store.close(); }
  }
});
