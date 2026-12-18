// Recount from the route inventory and replay every check from disk.
// Change one projected value at a time without touching the source.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {checkLocalReplies,checkSourceAssignments} from "../../compiler/bin/model/assignment-source.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const when=h=>(h.from?h.from+" on "+h.event:"init")+" L"+h.line;
const timing={"sent.safe_until":"safeUntil","sent.timeout":"timeout"};
const address=(h,i,j,k)=>JSON.stringify([when(h),i+1,j+1,k]);

function inventory(p,local) {
  const index=new Map();
  function add(id,type,host,key) {
    assert.ok(!index.has(id),id);
    index.set(id,{type,host,key});
  }
  function project(h,i,j,decl,host) {
    for (const [k,t] of Object.entries({...decl.shape,...decl.slots})) add(address(h,i,j,k),t,host,k);
  }
  for (const h of p.handlers) for (const [i,r] of h.routes.entries()) {
    if (local) {
      // Count fields by their source declarations, even if the event
      // projection forgot a coordinate. Keep repeat replies distinct.
      assert.equal(r.localReplies.length,r.localAnswers?.length??0);
      for (const [j,site] of (r.localAnswers??[]).entries()) {
        const [,d]=p.assignmentSource.schemas.sent.find(([key])=>key===site.operation);
        for (const [half,decl] of [["subject",d.fields],["answer",d.reply]]) {
          for (const [k,type] of decl) {
            const name=k.replace(half==="subject"?/^sent\.[^.]+/:/^reply/,half);
            add(address(h,i,j,name),type,site[half],name);
          }
        }
      }
      continue;
    }
    project(h,i,-1,p.states.find(s=>s.tag===r.to),r.updates);
    for (const [j,send] of r.sends.entries()) {
      project(h,i,j,send,send.fields);
      if (send.kind!=="local") for (const [k,t] of Object.entries(timing)) {
        if (Object.hasOwn(send,t)) add(address(h,i,j,k),"Int",send,t);
      }
    }
  }
  return index;
}

export function auditAssignments(p,report,dir,mutate,sum,local=false) {
  const {fields,checked,inactive,open,rows,unlisted,proof}=report;
  const indices=inventory(p,local);
  const compare=local?checkLocalReplies:checkSourceAssignments;
  assert.equal(unlisted,0);
  assert.equal(fields,indices.size);
  assert.equal(fields,checked+inactive+open);
  for (const [k,v] of Object.entries({fields,checked,inactive,open})) sum[k]+=v;
  if (!proof) {
    assert.equal(checked+inactive,0);
    return;
  }
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8",timeout:15000}).trim().split(/\s+/);
  assert.deepEqual(answers,proof.expected);
  const expected=[],hits=[];
  let skipped=0;
  for (const r of rows) {
    assert.equal(r.difference,"unsat",r.at);
    for (const {domain,slots} of r.groups) {
      assert.ok(["sat","unsat"].includes(domain));
      expected.push(domain);
      for (const s of slots) {
        const id=JSON.stringify([r.at,s.exit,local?s.reply:s.send??0,s.field]);
        const entry=indices.get(id);
        assert.ok(entry,id);
        indices.delete(id);
        assert.equal(entry.host[entry.key]!=null,s.represented);
        if (domain==="unsat") skipped++;
        else if (s.represented) hits.push({...entry,id});
      }
    }
    expected.push(r.difference);
  }
  assert.deepEqual(answers,expected);
  assert.equal(hits.length,checked);
  assert.equal(skipped,inactive);
  sum.answers+=answers.length;
  if (!mutate) return;
  for (const {host,key,type,id} of hits) {
    const original=host[key];
    host[key]=type==="Bool"?"(not "+original+")":"(+ "+original+" 1)";
    try {
      assert.throws(()=>compare(p),error=>error instanceof CoverageError &&
        error.message.startsWith("Solver values disagree"),id);
      sum.changed++;
    } finally {host[key]=original;}
  }
}
