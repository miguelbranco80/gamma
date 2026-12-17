// Whole public read, independent of how an input reached the current
// state. Only an exhaustive version can strengthen conditional answers.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {probeRead,ReadMismatch} from "./read-formula.mjs";
import {readArm} from "./read-structure.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {solve} from "./source-prefix.mjs";

const source=f=>Function.prototype.toString.call(f);
const schema=t=>Array.isArray(t)?"["+t.map(schema).join(", ")+"]":JSON.stringify(t);
const stamp=(digest,states,{proof,...row})=>hash(JSON.stringify([digest,states,row]));
const seal=({evidence,...data})=>hash(JSON.stringify(data));
const complete=(states,arms)=>same(states,arms.map(a=>a.state).sort());

// Independently check the actual emitted switch and return validator.
// This recognizes the compiler's current template, with TypeScript
// annotations erased by Node. Expression semantics trust code generation.
export function readDispatch({view,result,arms},states,program,fresh) {
  const text=source(program.views[view]);
  requireThat(program.info.digest===fresh.info.digest && text===source(fresh.views[view]) &&
    complete(states,arms),"Missing or changed view dispatcher");
  const lines=text.split("\n").map(s=>s.trim());
  let i=0;
  const expect=ok=>requireThat(ok,"Unexpected generated dispatcher for "+view);
  expect(lines[i++].replace(/\s/g,"")===view+"($snapshot){");
  expect(lines[i++]==="$snapshot = $snapshotValue($snapshot);");
  expect(lines[i++]==="switch ($snapshot.tag) {");
  for (const {state,binding} of arms) {
    expect(lines[i++]==='case "' + state + '": {');
    if (binding) expect(lines[i++]==="const "+(binding==="self"?binding:"g$"+binding)+" = $snapshot.value;");
    const expression=/^return \$values\.value\s*\((.+)\);$/.exec(lines[i++]);
    expect(expression && expression[1].startsWith(schema(result)+", ") && expression[1].endsWith(', "view '+view+'.result"'));
    expect(lines[i++]==="}");
  }
  expect(lines[i++]==="}" && lines[i++]==="}" && i===lines.length);
  return hash(text);
}

function oneArm(p,fresh,functions,row,arm,out,id) {
  const {state,line}=arm;
  try {
    const {script,evidence}=readArm(p.layout,p.machine.version,functions,row,arm);
    const proof={};
    if (script) {
      const expected=["sat","unsat"];
      requireThat(solve(script,{bytes:4<<20})===expected.join("\n"),"Possible unsafe read or unresolved arithmetic");
      proof.digest=hash(script);
      proof.expected=expected;
      if (out) {
        proof.file="read-safety-"+id+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
    }
    if (evidence.formula) {
      try { evidence.probes=probeRead(fresh,row.view,state,evidence.formula); }
      catch (e) {
        if (e instanceof ReadMismatch) throw e;
        evidence.probes={count:0,reason:e.message.slice(0,180)};
      }
    }
    return {state,line,status:"proved",evidence,...(script && {proof})};
  } catch (e) {
    if (e instanceof ReadMismatch) throw e;
    return {state,line,status:"open",reason:e.message.slice(0,180)};
  }
}

export async function readSafety(compiler,file,digest,out) {
  const report={status:"unverified",versions:[],
    scope:"Every generated read on a validated current state freshly committed to SQLite by this build. Includes the entire return validator, even for fields outside a particular question.",
    limits:"Assumes the compiler, protocol and pure validators, standard Node JSON and string limits, Z3, sufficient memory and stack, a working store and an open service with a matching owner and existing ticket. No old data, upgrade, admission, delivery or host output guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    const p=await enforcedProgram(compiler,file);
    const inventory=replyInventory(plan,p);
    if (!plan.replySchema.views.length) return;
    const fresh=await enforcedProgram(compiler,file,p);
    const {views,functions}=plan.viewReads;
    const states=Object.keys(p.layout.states[p.machine.version]).sort();
    requireThat(digest && digest===p.info.digest && states.length && states.length<=128 && views.length<=32 &&
      same(views.map(v=>[v.view,Array.isArray(v.result)?v.result[0]:v.result]),plan.replySchema.views),
      "Incomplete read inventory");
    report.digest=digest;
    report.states=states;
    report.inputs=inventory.inputs.length;
    for (const [i,v] of views.entries()) {
      const row={view:v.view,result:v.result,status:"open",arms:[]};
      report.versions.push(row);
      try {
        row.dispatch=readDispatch(v,states,p,fresh);
        row.arms=v.arms.map((a,j)=>oneArm(p,fresh,functions,v,a,out,i+"-"+j));
        if (!row.arms.every(a=>a.status==="proved")) continue;
        row.status="proved";
        row.proof=stamp(digest,states,row);
      } catch (e) {
        if (e instanceof ReadMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
    }
    report.status="analyzed";
    report.evidence=seal(report);
  } catch (e) {
    if (e instanceof ReadMismatch) report.status="disagreement";
    report.error=e.message.slice(0,180);
  }
  return report;
}

export function readInventory(report,digest) {
  return !!digest && report?.digest===digest && report.status==="analyzed" &&
    Array.isArray(report.versions) && !!report.states?.length && report.evidence===seal(report);
}

export function checkedReads(report,digest) {
  if (!readInventory(report,digest)) return [];
  const {states,versions}=report;
  if (new Set(states).size!==states.length || new Set(versions.map(r=>r.view)).size!==versions.length) return [];
  const rows=versions.filter(r=>r.status==="proved");
  for (const r of rows) {
    if (!r.dispatch || r.proof!==stamp(digest,states,r) || !complete(states,r.arms) ||
      !r.arms.every(a=>a.status==="proved" && a.evidence?.checks>0 &&
        (!a.evidence.failureTests || a.proof?.digest && same(a.proof.expected,["sat","unsat"])))) return [];
  }
  return rows;
}
