import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {originTargets,receiptOrigins,checkedReceiptOrigins} from "../../compiler/bin/model/receipt-origin.mjs";
import {proveReceiptOrigin} from "../../compiler/bin/model/receipt-origin-proof.mjs";
import {receiptOriginLines} from "../../compiler/bin/model/receipt-origin-text.mjs";
import {inspectOrigin} from "../../compiler/bin/model/receipt-origin-runs.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {replyContrasts} from "../../compiler/bin/model/reply-contrasts.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {auditOrigins} from "../auto-holdout/audit-origins.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const read=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const src=read("exp12-transfer/original"), locker=read("auto-holdout/field/pickup/app");
const rooms=read("exp6-first-use/rooms/main").split("\ncontract {")[0];
const version=id=>programs(src).find(x=>x.id===id).source;
const change=(s,a,b)=>{assert.equal(s.split(a).length,2);return s.replace(a,b);};
const copy=change(src,"enter Reserving(offer.order)","enter Reserving(offer.order with { revision: 17 })");
const loss=change(src,"enter Reconciling(order)","enter Reconciling(order with { revision: 17 })");
const poll=change(src,"stay Reconciling(order)","stay Reconciling(order with { revision: 17 })");
const outgoing=change(src,"send Fleet.hold(offer.order,","send Fleet.hold(offer.order with { revision: 17 },");
const yes="unsat", no="sat";

async function inspect(t,source,contrasts=false) {
  const {file,dir}=fixture(t,source), p=await enforcedProgram(gamma,file), d=p.info.digest;
  const e={remoteRules:await remoteRules(gamma,file,d)};
  if (contrasts) e.replyContrasts=await replyContrasts(gamma,file,d,e.remoteRules);
  const report=e.receiptOrigins=await receiptOrigins(gamma,file,d,e,dir);
  assert.equal(report?.status,"analyzed",report?.error??report?.gaps?.join(", "));
  const archive=JSON.parse(JSON.stringify(e));
  const rows=checkedReceiptOrigins(archive,d);
  assert.equal(rows.length,1);
  const [row]=rows, sum=auditOrigins(p.machine,row);
  const {claim:c}=row, answers=[no,yes,c.only?yes:no];
  for (const r of c.routes) {
    answers.push(no,r.one?yes:no,...r.pairs.map(x=>x.equal?yes:no));
  }
  if (c.routes.every(x=>x.one)) rerunProof(row,dir,answers);
  else rerunProof(row,dir,row.proof.expected);
  const lines=receiptOriginLines(archive,d);
  return {row,sum,c,lines,archive,d,p,file};
}

test("all five fields follow the queued order, including a receipt after repeated loss",async t=>{
  for (const source of [src,version("m05"),version("m11")]) {
    const {c,lines,sum}=await inspect(t,source);
    assert.equal(c.only,true);
    assert.equal(sum.timeouts,1);
    assert.equal(sum.equal,10);
    assert.equal(sum.histories,2);
    assert.deepEqual(c.selector,{to:"Finished",field:"saved.status",literal:"Held"});
    assert.deepEqual(c.routes.map(r=>r.event),["Fleet.hold::Issued","Fleet.lookup::Found"]);
    for (const r of c.routes) {
      assert.ok(r.one && r.pairs.every(x=>x.equal));
      assert.deepEqual(r.pairs.map(x=>x.input),["job","dock","van","bikes","revision"].map(k=>"input.order."+k));
    }
    assert.match(lines.join(" "),/Exactly one Fleet.hold was queued beforehand/);
    assert.doesNotMatch(lines.join(" "),/key|delivered|Open/);
  }
});

test("only the job follows from a job-only guard, and all eight deviations reach Held",async t=>{
  const {c,row,sum}=await inspect(t,version("m04"),true);
  assert.ok(c.only);
  assert.equal(sum.different,8);
  for (const [i,r] of c.routes.entries()) {
    assert.deepEqual(r.pairs.filter(x=>x.equal).map(x=>x.sent),["sent.order.job"]);
    assert.deepEqual(row.observations[i].map(x=>x.input).sort(),
      ["bikes","dock","revision","van"].map(k=>"input.order."+k));
  }
});

for (const [label,source,expected,losses] of [
  ["wrong write",outgoing,[[[17,0]],[[17,0]]],1],
  ["corrupt copy",copy,[[[0,17]],[[0,17]]],1],
  ["lost reply",loss,[[],[[0,17]]],1],
  ["second lookup",poll,[[],[[0,17]]],2]
]) test(label+" can change an accepted revision despite a full saved-order check",async t=>{
  const {c,row,lines}=await inspect(t,source);
  assert.ok(c.only);
  assert.deepEqual(row.observations.map(v=>v.map(x=>[x.queued,x.received])),expected);
  for (const x of row.observations.flat()) assert.equal(x.input,"input.order.revision");
  const last=row.trials[1].at(-1);
  assert.equal(last.example.inputs.filter(x=>x.event?.kind.endsWith("::TimedOut")).length,losses);
  assert.equal(last.example.state.value.status,"Held");
  assert.match(lines.join(" "),/Fleet.lookup::Found with input.order.revision/);
  assert.doesNotMatch(lines.join(" "),/Unproved comparisons/);
});

test("a different reply can also enter the identical result",async t=>{
  const {c,lines}=await inspect(t,change(src,'display("Closed", 0)','display("Held", 0)'));
  assert.equal(c.only,false);
  assert.ok(c.routes.every(r=>r.one && r.pairs.every(x=>x.equal)));
  assert.match(lines[0],/Other ways/);
  assert.match(lines[1],/From a fresh start, on entry to Finished with next.status = "Held" via Reserving/);
  assert.doesNotMatch(lines.join(" "),/requires/);
});

test("two real writes with the same fields cannot earn a single-request claim",async t=>{
  const twice=change(src,"      send Fleet.lookup(order.job, timeout: 5s)\n      stay Reconciling(order)",
    "      send Fleet.hold(order, timeout: 5s, safe_until: now + 90s)\n      enter Reserving(order)");
  const {c,lines,sum}=await inspect(t,twice);
  assert.equal(sum.unproved,2);
  assert.ok(c.routes.every(x=>!x.one && !x.pairs.some(y=>y.equal)));
  assert.doesNotMatch(lines.join(" "),/Exactly one|sent.order/);
});

test("a later changed lease can affect a terminal tag with no status field",async t=>{
  const altered=change(locker,"enter Tracing(slot)",'enter Tracing(slot with { lease: "new" })');
  const {row,c}=await inspect(t,altered);
  assert.deepEqual(c.selector,{to:"Opened"});
  assert.equal(c.only,true);
  assert.deepEqual(row.observations.map(x=>x.map(y=>y.input)),[[],["input.slot.lease"]]);
});

test("a scalar result can identify two equal write fields or disagree with the key",async t=>{
  const both=change(rooms,"claim(operation, checked, slot, customer,","claim(operation, checked, slot, operation,");
  const {c}=await inspect(t,both);
  for (const r of c.routes) assert.deepEqual(r.pairs.filter(x=>x.equal).map(x=>x.sent).sort(),["sent.customer","sent.key"]);
  const {row,sum}=await inspect(t,change(rooms,"owner == operation","owner != operation"));
  assert.equal(sum.different,2);
  for (const xs of row.observations) assert.equal(xs[0].sent,"sent.key");
});

test("the locker search can change an earlier lease even when the first example happened to match",async t=>{
  const source=change(locker,"enter Tracing(slot)",'enter Tracing(slot with { lease: "new" })');
  const {row}=await inspect(t,source);
  const history=row.trials[1], last=history.at(-1);
  const lease=t=>t.rows.find(x=>x.kind==="Locker.release").payload.slot.lease;
  assert.equal(last.example.inputs.at(-1).event.payload.slot.lease,"new");
  assert.notEqual(lease(last),"new");
  assert.equal(last.example.state.tag,"Opened");
  // The solver is free to avoid the coincidence on the first try.
  if (history.length>1) assert.equal(lease(history[0]),"new");
});

test("reject a changed route, a borrowed receipt and an inconsistent persisted order",async t=>{
  const {d,archive:e,file,p,row}=await inspect(t,src);
  const [{operation,targets}]=originTargets(e.remoteRules,d);
  const plan=inductionPlan(gamma,file,d);
  plan.handlers.find(x=>x.event==="Fleet.lookup::Found").routes[0].updates["saved.status"]="0";
  assert.throws(()=>proveReceiptOrigin(plan,p,operation,targets),CoverageError);
  const corrupt=structuredClone(row.trials[1][0]);
  corrupt.rows.find(x=>x.kind==="Fleet.hold").payload.order.revision=99;
  assert.throws(()=>inspectOrigin(row.claim,row.claim.routes[1],corrupt,targets[1]),RequestMismatch);
  assert.throws(()=>auditOrigins(p.machine,{...row,trials:[row.trials[0],[corrupt]]}),assert.AssertionError);
  assert.deepEqual(checkedReceiptOrigins({...e,remoteRules:(await inspect(t,loss)).archive.remoteRules},d),[]);
  assert.deepEqual(checkedReceiptOrigins(e,d+"0"),[]);
  for (const corrupt of [
    r=>r.claim.routes.pop(),r=>r.trials[1].pop(),r=>r.proof.expected.pop(),
    r=>r.claim.routes[0].pairs[0].equal=false,r=>r.trials[0][0].rows[1].payload.order.dock="elsewhere"
  ]) {
    const copy=structuredClone(e);
    corrupt(copy.receiptOrigins.rows[0]);
    assert.deepEqual(checkedReceiptOrigins(copy,d),[]);
    assert.deepEqual(receiptOriginLines(copy,d),[]);
  }
});

test("the two timeouts and the accepted wrong revision survive the public CLI",t=>{
  const {file,dir}=fixture(t,poll);
  const out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  const data=report.evidence, r=checkedReceiptOrigins(data,data.currentInduction.digest)[0];
  rerunProof(r,join(out,"current"),r.proof.expected);
  assert.equal(r.trials[1].at(-1).example.inputs.filter(x=>x.event?.kind.endsWith("::TimedOut")).length,2);
  for (const s of [text,decisionLines(report).join(" "),brief(report)]) {
    assert.match(s.replace(/\s+/g," "),/order.revision = 0.*Fleet.lookup::Found with input.order.revision = 17.*next.status = "Held"/);
  }
  data.receiptOrigins.rows[0].proof.expected.pop();
  assert.doesNotMatch(brief(report),/Fleet.lookup::Found with input.order.revision/);
});
