// A formatter experiment. A different checked expression can mean exactly
// the same thing. Neither similar nor different text is a verdict on intent.
import assert from "node:assert/strict";
import {checkedStart} from "../../compiler/bin/model/start-replay.mjs";
import {checkedEvents} from "../../compiler/bin/model/event-coverage.mjs";
import {checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {checkedMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {checkedAnswers} from "../../compiler/bin/model/read-answers.mjs";
import {checkedTables} from "../../compiler/bin/model/reply-table-run.mjs";
import {checkedAssignments} from "../../compiler/bin/model/reply-assignments.mjs";
import {digest} from "./subjects.mjs";

// Keep branch order, state names, conditions, assignments, queued fields
// and literal strings. Ignore source locations and all example/proof data.
const fingerprint=claim=>digest(JSON.stringify(claim,(k,v)=>k==="line"?undefined:v));

export function fingerprints({evidence:e}) {
  const d=e?.currentInduction?.digest, facts={};
  if (!d) return facts;
  function add(kind,key,claim) {
    const id=JSON.stringify([kind,...key]);
    assert(!Object.hasOwn(facts,id),id);
    facts[id]=fingerprint(claim);
  }
  const start=checkedStart(e.startRules,d);
  if (start) add("start",[],start.claim);
  const coverage=checkedEvents(e,d);
  for (const {claim:c} of [...checkedRules(e.eventRules,d,{direct:true}),...checkedMultiple(e.eventMultiple,d)]) {
    if (coverage?.rows.some(x=>x.status==="complete" && x.state===c.state && x.event===c.event))
      add("event",[c.state,c.event],c);
  }
  for (const {view,arms} of checkedAnswers(e.readSafety,d))
    for (const a of arms) add("read",[view,a.state],a.evidence.formula);
  for (const c of checkedTables(e.replyTables,d))
    add("reply",[c.state,c.operation,c.field],c.entries);
  for (const {claim:c} of checkedAssignments(e.replyAssignments,d))
    add("save",[c.state,c.event],c);
  return facts;
}

export function overlap(rows) {
  const good=new Map(rows.filter(r=>r.group==="good").map(r=>[r.sourceSHA256,r]));
  const result={};
  for (const row of rows) {
    const before=good.get(row.previousSHA256);
    if (!before || row.sourceSHA256===row.previousSHA256) continue;
    const a=before.facts,b=row.facts;
    const rec=result[row.group]??={pairs:0,identical:0,changedFact:0,coverageOnly:0,
      sameFacts:0,empty:0,families:{},examples:[]};
    rec.pairs++;
    if (row.brief!==before.brief) continue;
    rec.identical++;
    const matching=Object.keys(a).filter(k=>Object.hasOwn(b,k));
    const changes=new Set(matching.filter(k=>a[k]!==b[k]).map(k=>JSON.parse(k)[0]));
    if (changes.size) rec.changedFact++;
    else if (matching.length!==Object.keys(a).length || matching.length!==Object.keys(b).length) rec.coverageOnly++;
    else if (matching.length) rec.sameFacts++;
    else rec.empty++;
    for (const key of changes) rec.families[key]=(rec.families[key]??0)+1;
    rec.examples.push({app:row.app,id:row.id,label:row.label,changes:[...changes]});
  }
  return result;
}
