// Count shared nominal records before reading the proofs. Re-run each
// certificate and compare whole SQLite values independently of the
// proposed field lists. Supply NEW_DIR and one or more program paths.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRecordAgreements,recordAgreement} from "../../compiler/bin/model/record-agreement.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {gamma} from "./choice-cases.mjs";

const [dir,...files]=process.argv.slice(2);
assert(dir && files.length,"Pass NEW_DIR and program filenames");
mkdirSync(dir);
writeFileSync(join(dir,"files.json"),JSON.stringify(files,null,2)+"\n");
const counts={programs:files.length,sites:0,nominal:0,missed:0,withResults:0,rows:0,caller:0,reply:0,local:0,
  equal:0,different:0,open:0,fields:0,examples:0,certificates:0};
function ordinary(layout,t,result=[]) {
  if (typeof t==="string" && Object.hasOwn(layout.types,t)) {
    if (layout.types[t][0]==="record") result.push(t);
    return ordinary(layout,layout.types[t],result);
  }
  if (t?.[0]==="record") for (const sub of Object.values(t[1])) ordinary(layout,sub,result);
  return result;
}
const get=(value,key)=>key.split(".").slice(1).reduce((v,k)=>v[k],value);
for (const [i,file] of files.entries()) {
  const p=await enforcedProgram(gamma,file),{layout,machine:m}=p,digest=p.info.digest;
  const plan=inductionPlan(gamma,file,digest,{events:true}), matches=[];
  for (const h of plan.handlers) {
    if (!h.from || !(m.inputs.events.has(h.event) || m.inputs.replies.has(h.event))) continue;
    for (const [index,r] of h.routes.entries()) for (const [ordinal,s] of r.sends.entries()) {
      counts.sites++;
      const a=ordinary(layout,layout.states[m.version][r.to]),b=ordinary(layout,layout.operations[s.operation]?.payload);
      const common=a.filter(x=>a.filter(y=>x===y).length===1 && b.filter(y=>x===y).length===1);
      if (common.length) matches.push({state:h.from,event:h.event,index,ordinal,common});
    }
  }
  counts.nominal+=matches.length;
  const out=join(dir,String(i));
  mkdirSync(out);
  const e={eventRules:await eventRules(gamma,file,digest,out,{direct:true}),
    eventMultiple:await eventMultiple(gamma,file,digest,out),remoteRules:await remoteRules(gamma,file,digest,out)};
  e.recordAgreement=await recordAgreement(gamma,file,digest,e,out);
  const path=join(out,"e.json");
  writeFileSync(path,JSON.stringify(e));
  const rows=checkedRecordAgreements(JSON.parse(readFileSync(path)),digest);
  if (!e.recordAgreement && !matches.length) continue;
  assert.equal(e.recordAgreement?.status,"analyzed",file+" "+e.recordAgreement?.error);
  const all=e.recordAgreement.rows;
  counts.withResults+=Number(!!rows.length);
  counts.open+=all.length-rows.length;
  const originals=[...e.eventRules?.rows??[],...e.eventRules?.direct??[],...e.eventMultiple?.rows??[],...e.remoteRules?.rows??[]];
  const seen=new Set();
  function rerun(proof) {
    if (seen.has(proof.file)) return;
    seen.add(proof.file);
    const file=join(out,proof.file);
    assert.equal(hash(readFileSync(file)),proof.digest);
    const answers=execFileSync("z3",[file],{encoding:"utf8",timeout:15000}).trim().split("\n");
    assert.deepEqual(answers,proof.expected);
    counts.certificates++;
  }
  for (const r of rows) {
    counts.rows++;
    counts[m.inputs.replies.has(r.event)?"reply":"caller"]++;
    counts.local+=Number(!!m.local);
    counts[r.status]++;
    counts.fields+=r.fields.length;
    const rule=originals.find(x=>x.state===r.state && x.event===r.event);
    assert.equal(hash(JSON.stringify(rule)),r.rule);
    rerun(rule.proof);
    if (r.proof) rerun(r.proof);
    const samples=r.status==="different"?[r.example]:rule.examples.filter(x=>x.index===r.index);
    assert(samples.length);
    for (const x of samples) {
      counts.examples++;
      const next=get((x.next??x.batch?.order[x.decision].next??x.state).value,r.next);
      const sent=get((x.requests?.[r.ordinal]??x.request).payload,r.sent);
      if (r.status==="equal") assert.deepEqual(next,sent);
      else assert.notDeepEqual(next,sent);
    }
  }
  const missed=matches.filter(x=>!rows.some(r=>r.state===x.state && r.event===x.event && r.index===x.index &&
    r.ordinal===x.ordinal && x.common.includes(r.record)));
  counts.missed+=missed.length;
  console.log(i,file,rows.length+"/"+matches.length,rows.filter(r=>r.status==="different").map(r=>r.event),missed);
}
console.log(JSON.stringify(counts));
