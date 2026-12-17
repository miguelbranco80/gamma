import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {receiptCriterionLines} from "../../compiler/bin/model/receipt-criteria.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const read=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const transfer=read("exp12-transfer/original"), pickup=read("auto-holdout/field/pickup/app");
const version=id=>programs(transfer).find(x=>x.id===id).source;
const partial=pickup.replace("proof.slot == slot",
  "proof.slot.parcel == slot.parcel && proof.slot.station == slot.station && proof.slot.bay == slot.bay");

async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,undefined,dir)));
  const {digest}=report, rules=checkedRemoteRules(report,digest);
  assert.ok(rules.length,report.error);
  assert.equal(rules.length,report.rows.length,report.rows.find(x=>x.status!=="proved")?.reason);
  const lines=receiptCriterionLines(report,digest);
  return {report,lines,dir,file,rule:event=>rules.find(x=>x.event===event)};
}

test("a job and a nonempty code suffice on both paths only in the partial version",async t=>{
  const full=await inspect(t,transfer), edit=await inspect(t,version("m04"));
  assert.equal(full.lines[0],edit.lines[0]);
  assert.match(full.lines[1],/input.order = saved on \{bikes, dock, job, revision, van\} and input.code ≠ ""/);
  assert.doesNotMatch(full.lines[1],/Omits/);
  assert.deepEqual(edit.lines,[
    'Committed Fleet.hold::Issued or (TimedOut/UncertainCrash then Fleet.lookup::Found) → next.status = "Held" exactly when',
    '  input.order.job = saved.job and input.code ≠ "". Omits bikes, dock, revision, van. Loss/timeouts keep saved.job.',
  ]);
  assert.ok([...edit.lines,...full.lines].every(x=>x.length<=118));
  const plan=inductionPlan(gamma,edit.file,edit.report.digest,{events:true});
  for (const event of ["Fleet.hold::Issued","Fleet.lookup::Found"]) {
    for (const x of [full,edit]) rerunProof(x.rule(event),x.dir,["sat","sat","unsat"]);
    // A complete guard borrowed from the original no longer characterizes this exit.
    const h=plan.handlers.find(h=>h.event===event);
    assert.throws(()=>proveCases(plan,h,full.rule(event).claim.cells),/conflicting/);
  }
  for (const event of ["Fleet.hold::TimedOut","Fleet.hold::UncertainCrash","Fleet.lookup::TimedOut"])
    rerunProof(edit.rule(event),edit.dir,["sat","unsat"]);
  assert.deepEqual(receiptCriterionLines(edit.report,full.report.digest),[]);
  edit.rule("Fleet.lookup::Found").claim.cells[0].condition.rule.pop();
  assert.deepEqual(receiptCriterionLines(edit.report,edit.report.digest),[]);
});

test("extra conditions survive compression even on an unmatched coordinate",async t=>{
  const {lines}=await inspect(t,version("m04").replace('permit.code != ""',
    'permit.code != "" && permit.code != "void" && permit.order.revision > 0'));
  assert.match(lines[1],/input.code ≠ "" and input.code ≠ "void" and input.order.revision > 0/);
  assert.match(lines[1],/Omits bikes, dock, van/);
  const choice=await inspect(t,transfer.replace("permit.order == order",
    "(permit.order.job == order.job || permit.order.van == order.van)"));
  assert.deepEqual(choice.lines,[]);
});

test("a retry can change a lookup key without changing the receipt test",async t=>{
  const one=await inspect(t,version("m01")), change=await inspect(t,version("m11"));
  assert.equal(one.lines[0],change.lines[0]);
  assert.doesNotMatch(one.lines[1],/timeouts|Retry/);
  assert.match(change.lines[1],/Retry job = saved.van \(was saved.job\)/);
  assert.ok(change.lines.every(x=>x.length<=118));
});

test("a locker lookup retains exactly the compared values, or gets a separate test",async t=>{
  const {lines}=await inspect(t,partial);
  assert.match(lines[0],/Released or \(TimedOut\/UncertainCrash then Locker.history::Found\) → Opened exactly when/);
  assert.match(lines[1],/input.slot = saved on \{bay, parcel, station\} and input.slip ≠ "". Omits input.slot.lease/);
  const changed=source=>source.replace("enter Tracing(slot)",'enter Tracing(slot with { lease: "new" })');
  assert.deepEqual((await inspect(t,changed(partial))).lines,lines);
  const strict=await inspect(t,changed(pickup));
  const text=strict.lines.join(" ");
  assert.match(text,/Released → Opened/);
  assert.match(text,/Found → Opened/);
  assert.doesNotMatch(text,/Omits|TimedOut|UncertainCrash/);
});

test("the lookup can have its own guard and an enforced exchange can filter a field",async t=>{
  const site="on Locker.history::Found(proof) => {\n      if confirms(slot, proof)";
  const {lines}=await inspect(t,partial.replace(site,site+' && proof.slot.lease != ""'));
  const text=lines.join(" ");
  assert.match(text,/Released → Opened.*Omits input.slot.lease/);
  assert.match(text,/Found → Opened.*input.slot.lease ≠ ""/);
  assert.doesNotMatch(text,/TimedOut|UncertainCrash/);
  const guarded=await inspect(t,partial+
    "\ncontract { enforce lease on Locker.release::Released(slot, proof) => proof.slot.lease == slot.lease }\n");
  assert.deepEqual(guarded.lines,[]);
});

test("a scalar can reverse polarity, and different coordinates stay explicit",async t=>{
  const plain=read("exp6-first-use/rooms/main").split("\ncontract {")[0];
  for (const op of ["==","!="]) {
    const {lines}=await inspect(t,plain.replace("owner == operation","owner "+op+" operation"));
    assert.match(lines[0],/Calendar.claim::Holder or .*Calendar.lookup::Holder\) → next.status = "Booked" exactly when/);
    assert.ok(lines[1].includes("input "+(op==="=="?"=":"≠")+" start.operation."));
    assert.doesNotMatch(lines[1],/saved|Omits/);
  }
  const {lines}=await inspect(t,version("m04").replace("permit.order.job","permit.order.dock"));
  assert.match(lines[1],/input.order.dock = saved.job/);
  assert.match(lines[1],/Omits input.order.\{bikes, job, revision, van\}/);
  const ambiguous=await inspect(t,transfer.replace('display("Call dispatch", 0)','display("Held", 0)'));
  assert.deepEqual(ambiguous.lines,[]);
});

test("the two long views keep the receipt test separate from an individual replay",t=>{
  const {file,dir}=fixture(t,version("m04"));
  const body=execFileSync(gamma,["review",file,"--out",join(dir,"out")],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(dir,"out/report.json")));
  for (const lines of [body,decisionLines(report).join(" ")]) {
    const s=lines.replace(/\s+/g," ");
    assert.match(s,/Fleet.hold::Issued or \(TimedOut\/UncertainCrash then Fleet.lookup::Found\) → next.status = "Held" exactly when input.order.job = saved.job and input.code ≠ ""/);
    assert.match(s,/Omits bikes, dock, revision, van/);
  }
  delete report.evidence.remoteRules;
  assert.doesNotMatch(decisionLines(report).join(" "),/Omits bikes/);
});
