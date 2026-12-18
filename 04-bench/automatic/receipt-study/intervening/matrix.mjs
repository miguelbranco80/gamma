// Manual, serial campaign from the checkout root after building Gamma.
// node 04-bench/automatic/receipt-study/intervening/matrix.mjs
// Before this campaign we expected four ordinary witnesses, 28 additional
// witnesses and an exact conditional answer for all 32 paths.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkedInterventions} from "../../../../compiler/bin/model/receipt-interventions.mjs";
import {gamma,rerunProof} from "../../choice-cases.mjs";
import {code} from "./sources.mjs";

function program(mask) {
  const gates=[];
  if (mask&1) gates.push("c.batch == batch");
  if (mask&2) gates.push("packed > 1");
  if (mask&4) gates.push("c.pieces == 37");
  const guard="if c.batch == batch {";
  assert.equal(code.split(guard).length,2);
  const source=code.replace(guard,"if "+(gates.join(" && ")||"true")+" {");
  if (!(mask&8)) return source;
  const body="if confirms(s, batch, total) { enter Stored(s) }\n      else { enter Inspect }";
  assert.equal(source.split(body).length,2);
  return source.replace(body,'if s.rack == "night" { '+body+' } else { '+body.replace("batch, total","batch, packed")+' }');
}

// This oracle does not call generated decisions, the solver or the
// verifier's evaluator. The board depends on the same slip in both runs.
function oracle(mask,start,slip,event) {
  const direct=slip.batch===start.batch && slip.rack!=="" && slip.pieces===start.packed;
  if (mask&1 && event.batch!==start.batch || mask&2 && start.packed<=1 ||
      mask&4 && event.pieces!==37 || mask&8 && slip.rack!=="night") return [direct,direct];
  return [direct,slip.batch===start.batch && slip.rack!=="" && slip.pieces===event.pieces];
}

function holds(env,f) {
  if (!f.field) {
    assert.ok(Object.hasOwn(env,f.key) && Object.hasOwn(env,f.other));
    return (env[f.key]===env[f.other])===f.equal;
  }
  assert.ok(Object.hasOwn(env,f.field));
  const v=env[f.field];
  switch (f.op) {
    case "=": return v===f.value;
    case ">": return v>f.value;
    case "<": return v<f.value;
    case ">=": return v>=f.value;
    case "<=": return v<=f.value;
    default: assert.fail("Unknown comparison "+f.op);
  }
}

function audit(mask,needed) {
  const counts=[1,2,3,37,50];
  let cases=0,changes=0,falseNeed=0,falseForce=0;
  for (const packed of counts) for (const caller of counts) for (const received of counts)
    for (const id of ["B","batch-1"]) for (const cid of [id,"other"]) for (const rid of [id,"other"])
      for (const rack of ["","night","day"]) {
        const [direct,recovered]=oracle(mask,{batch:id,packed},{batch:rid,pieces:received,rack},{batch:cid,pieces:caller});
        const env={"start.batch":id,"start.packed":packed,"input.batch":cid,"input.pieces":caller,
          "receipt.batch":rid,"receipt.pieces":received,"receipt.rack":rack};
        const all=needed.every(f=>holds(env,f));
        cases++;
        if (direct!==recovered) {
          changes++;
          if (!all) falseNeed++;
        }
        if (all && direct && recovered) falseForce++;
      }
  return {cases,changes,falseNeed,falseForce};
}

function checkDisplays(mask,{direct,lookup,edits}) {
  const args=direct.commits[0].input.init;
  const slip=direct.commits.at(-1).input.event.payload;
  const board=filed=>filed?{status:"Filed",pieces:slip.pieces,rack:slip.rack}:{status:"Check",pieces:0,rack:""};
  for (const trial of edits) {
    assert.deepEqual(trial.commits.at(-1).input.event.payload,slip);
    const event=trial.commits.at(-2).input.event;
    assert.equal(event.kind,"Recount");
    const [a,b]=oracle(mask,args,slip,event.payload);
    assert.deepEqual(direct.commits.at(-1).views.v1,board(a));
    assert.deepEqual(lookup.commits.at(-1).views.v1,board(a));
    assert.deepEqual(trial.commits.at(-1).views.v1,board(b));
  }
}

async function review(dir,mask) {
  const file=join(dir,mask+".gamma"),out=join(dir,"review-"+mask),current=join(out,"current");
  writeFileSync(file,program(mask));
  execFileSync(gamma,["review",file,"--out",out,"--brief"],{timeout:180000});
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const rows=checkedInterventions(JSON.parse(JSON.stringify(e)),current);
  assert.deepEqual(rows.map(r=>r.q.loss).sort(),["Studio.register::TimedOut","Studio.register::UncertainCrash"]);
  return rows.map(row=>{
    rerunProof(row,current,row.proof.expected);
    assert.equal(row.answer.all,"open");
    assert.notEqual(row.proposal.witness,undefined);
    assert.deepEqual(row.answer.forced,{path:"v1.status",before:"Filed",after:"Check"});
    checkDisplays(mask,row.runs);
    const counts=audit(mask,row.answer.needed);
    assert.ok(counts.changes>0 && counts.changes<counts.cases);
    assert.equal(counts.falseNeed+counts.falseForce,0,"Unsound condition for mask "+mask);
    return {...counts,guided:row.search?.status==="replayed"};
  });
}

if (import.meta.main) {
  // Positive controls for the audit itself. Invent a count restriction,
  // then drop every condition from the promised outcome.
  assert.ok(audit(0,[{field:"input.pieces",op:"=",value:37}]).falseNeed>0);
  assert.ok(audit(0,[]).falseForce>0);
  const dir=mkdtempSync(join(tmpdir(),"gamma-kiln-"));
  try {
    const rows=[];
    for (let mask=0;mask<16;mask++) rows.push(...await review(dir,mask));
    const total=k=>rows.reduce((n,r)=>n+r[k],0);
    const guided=rows.filter(r=>r.guided).length;
    const summary={programs:16,paths:rows.length,initial:rows.length-guided,guided,
      cases:total("cases"),changes:total("changes"),falseNeed:total("falseNeed"),falseForce:total("falseForce")};
    console.log(summary);
    assert.equal(summary.cases,96000);
    assert.equal(summary.changes,3096);
  } finally {rmSync(dir,{recursive:true,force:true});}
}
