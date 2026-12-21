// Check all remote handlers against the compiler's independent structural
// traversal. Save and solve each actual certificate before counting it.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {remoteTargets} from "../../compiler/bin/model/remote-examples.mjs";
import {checkRemotePeerExample,remotePeer} from "../../compiler/bin/model/remote-peer.mjs";

export const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
export const source=name=>resolve(import.meta.dirname,"..",
  ["publish","indexer"].includes(name)?"exp5-publish":"exp4-payments",name+".gamma");
export const corpus=["payout","payout-v2","writer","publish","indexer"];
const archive=r=>JSON.parse(JSON.stringify(r));

export async function inspectPeer(file,peer) {
  const plan=inductionPlan(gamma,file,undefined,{events:true});
  const p=await enforcedProgram(gamma,file);
  const search={explored:{decisions:0,stores:0},cache:[],traces:[]};
  const bound=await remotePeer(gamma,file,plan,p,peer,search);
  const handlers=plan.handlers.filter(h=>p.machine.inputs.replies.has(h.event));
  return {plan,p,bound,handlers,search};
}

export function solvePeer(dir,index,partition) {
  const {script,expected,claim}=partition, file=join(dir,"peer-"+index+".smt2");
  writeFileSync(file,script,{flag:"wx"});
  assert.equal(hash(readFileSync(file)),hash(script));
  const actual=execFileSync("z3",[file],{encoding:"utf8",timeout:10000}).trim().split(/\s+/);
  assert.deepEqual(actual,expected);
  assert.deepEqual(actual,[...claim.cells.map(()=>"sat"),...(claim.excluded??[]).map(()=>"unsat"),"unsat"]);
}

export async function auditPeer(file,peer) {
  const {plan,p,handlers,bound,search}=await inspectPeer(file,peer);
  const {coverage}=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  const inputs=coverage.filter(([,event])=>p.machine.inputs.replies.has(event));
  assert.deepEqual(handlers.map(h=>[h.from,h.event,h.line]),inputs.map(x=>x.slice(0,3)));
  assert.ok(inputs.length);
  const dir=mkdtempSync(join(tmpdir(),"gamma-peer-proof-")), rows=[];
  try {
    for (const [i,h] of handlers.entries()) {
      const result=bound.rule(h), {claim}=result;
      solvePeer(dir,i,result);
      const examples=archive(await bound.examples(h,claim,new Set()));
      assert.deepEqual(examples.map(e=>e.target),remoteTargets(claim));
      const exits=inputs[i][5];
      assert.deepEqual([...new Set(claim.cells.map(c=>c.index)),...(claim.excluded??[]).map(x=>x.index)]
        .sort((a,b)=>a-b),exits.map((_,i)=>i));
      for (const [k,c] of claim.cells.entries()) {
        assert.deepEqual(c.unknown,[]);
        const sends=c.queue?[[c.queue.operation,c.queue.kind,c.queue.line,false]]:[];
        assert.deepEqual([c.to,c.entered,c.line,sends,c.reply?[false]:[],c.arm?[c.arm.event,c.arm.delayMs]:null],
          exits[c.index]);
        assert.ok(examples.some(e=>e.target.i===k && e.index===c.index && e.state.tag===c.to));
        assert.equal(c.terminal,p.machine.terminalTags.has(c.to));
        if (c.reply) {
          const [actual]=h.routes[c.index].localAnswers;
          assert.deepEqual([c.reply.operation,c.reply.line,c.reply.before],[actual.operation,actual.line,actual.before]);
          assert.deepEqual(c.reply.values.map(v=>v.field),Object.keys({...actual.subject,...actual.answer}));
        }
      }
      for (const e of examples) checkRemotePeerExample(archive(claim),e,plan.digest);
      rows.push({claim,examples});
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
  return {plan,bound,handlers,rows,explored:search.explored};
}

if (import.meta.main) {
  const files=process.argv.slice(2);
  const totals={rules:0,examples:0,calls:0,resumed:0,reboots:0};
  for (const file of files.length?files:corpus.map(source)) {
    const {rows}=await auditPeer(file), examples=rows.flatMap(r=>r.examples);
    totals.rules+=rows.length;
    totals.examples+=examples.length;
    totals.calls+=examples.filter(e=>e.caller?.waiting).length;
    totals.resumed+=examples.filter(e=>e.resumed).length;
    totals.reboots+=examples.flatMap(e=>e.reboots).length;
  }
  console.log(JSON.stringify(totals));
}
