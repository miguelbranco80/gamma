// A pair of guarded replays identifies a question. It supplies no
// restriction on the clock, arguments or states in the proof.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {observedLoss} from "./receipt-actions.mjs";
import {checkedAsymmetry} from "./receipt-asymmetry.mjs";
import {question} from "./receipt-equation.mjs";
import {checkedViewFields,proveReceiptViews,viewFindings,viewLimits} from "./receipt-view-proof.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const digest=x=>hash(JSON.stringify(x));
const certificates=[["guards","source-guards"],["assignments","source-assignments"],["viewProjection","source-views"]];

function script(proof,name,dir) {
  return proof?.digest && (!dir || (proof.file===name+".smt2" &&
    hash(readFileSync(join(dir,proof.file)))===proof.digest));
}

function source(e,dir) {
  const f=e.currentInduction,x=e.currentExecutions;
  requireThat(f?.status==="proved" && f.digest && x?.status==="sampled" &&
    !x.program.ignoredEnforcements && f.digest===x.program.digest && !f.gaps.length &&
    f.guards.branches===f.guards.checked && !f.assignments.open && !f.assignments.unlisted &&
    !f.viewProjection.open && !f.viewProjection.noResult && f.viewProjection.checked>0 &&
    f.viewProjection.checked+f.viewProjection.infeasible===f.viewProjection.pairs &&
    script(f.proof,"induction",dir),"Need full decision and display checks for the same build");
  for (const [key,name] of certificates) {
    const x=f[key];
    if (x.proof || x.checked) requireThat(script(x.proof,name,dir),"Missing "+name+" check");
  }
  return digest([f.digest,f.proof,...certificates.map(([k])=>f[k])]);
}

function settled(c,step,input,ending) {
  return step?.phase==="Step" && !step.ignored && !step.deferred && step.state===ending.tag &&
    step.event===input.event.kind && step.atMs===input.atMs && input.atMs===c.atMs &&
    same(step.input.event,input.event) && input.event.kind.startsWith(c.kind+"::") &&
    input.event.attemptId===c.attemptId && input.event.claimGen===c.claimGen;
}

function histories({write,start},pair,loss) {
  const a=pair.direct.history,c=pair.recovered.history,b=c.read;
  requireThat(same(start.calls.at(-1),write) && write.boot===1 && !write.readonly &&
    observedLoss(write,c,loss) && c.steps.length===2 && c.inputs.length===2 &&
    c.readStatus==="Settled" && b.readonly && b.boot===1+c.reboots.length && b.atMs===c.inputs[0].atMs &&
    a.steps.length===1 && a.inputs.length===1 && !a.reboots.length && a.writeStatus==="Settled" &&
    same(a.records,c.records) && settled(write,a.steps[0],a.inputs[0],pair.direct.ending) &&
    settled(b,c.steps[1],c.inputs[1],pair.recovered.ending) &&
    same(a.inputs[0].event.payload,c.inputs[1].event.payload),"Incomplete matched receipt history");
}

function questions(e,dir) {
  const groups=new Map(),add=(s,loss)=>{
    const q=question(s),key=JSON.stringify(q);
    for (const x of [s,s.control].filter(Boolean)) {
      histories(s,x,loss);
      requireThat(same(q,question({...x,start:s.start})),"Different receipt paths in control");
    }
    if (!groups.has(key)) groups.set(key,{q,samples:[]});
    groups.get(key).samples.push(s);
  };
  for (const [r,loss] of [[e.receiptPaths,"TimedOut"],[e.reopenedReceipts,"UncertainCrash"]]) {
    if (r?.status!=="sampled") continue;
    requireThat(!r.program.ignoredEnforcements && r.program.digest===e.currentInduction.digest,"Different receipt build");
    for (const s of r.samples) add(s,loss);
  }
  if (e.receiptAsymmetry?.status==="sampled") {
    const rows=checkedAsymmetry(e.receiptAsymmetry,e.currentInduction,dir);
    requireThat(rows.length,"Missing receipt comparisons");
    for (const r of rows) add(r.sample,r.loss);
  }
  return [...groups.values()];
}

export function visible(ending,path) {
  const [view,...ks]=path.split(".");
  return ks.reduce((o,k)=>o[wireKey(k)],ending.views[view]);
}

function observations({samples},fields) {
  const read=x=>fields.map(({path,type})=>{
    const v=visible(x.ending,path);
    requireThat(type==="Int"?Number.isSafeInteger(v):typeof v===(type==="Bool"?"boolean":"string"),
      "Missing displayed value "+path);
    return v;
  });
  return samples.flatMap(s=>[s,s.control].filter(Boolean).map(x=>({direct:read(x.direct),lookup:read(x.recovered)})));
}

export function confirmViews(row,pairs) {
  const {all,outcomes,implications}=row;
  const check=(result,equal)=>result==="open" || (result==="equal")===equal;
  for (const {direct:a,lookup:b} of pairs) {
    if (!check(all,same(a,b)) || outcomes.some(({relation},i)=>!check(relation,a[i]===b[i])))
      throw new RequestMismatch("The two committed displays contradict their proved relationship.");
    for (const {path,value,directToLookup,lookupToDirect} of implications) {
      const i=outcomes.findIndex(o=>o.path===path);
      if ((directToLookup && a[i]===value && b[i]!==value) || (lookupToDirect && b[i]===value && a[i]!==value))
        throw new RequestMismatch("The two committed values of "+path+" contradict a proved implication.");
    }
  }
}

export async function receiptViews(compiler,file,e,dir) {
  if (![e.receiptPaths,e.reopenedReceipts,e.receiptAsymmetry].some(r=>r?.status==="sampled")) return;
  try {
    const basis=source(e,dir),groups=questions(e,dir);
    if (!groups.length) return;
    const p=await enforcedProgram(compiler,file);
    const plan=inductionPlan(compiler,file,e.currentInduction.digest,{views:true});
    const fields=checkedViewFields(plan,p);
    for (const [k] of certificates) requireThat(plan[k].proof?.digest===e.currentInduction[k].proof?.digest,
      "Different source checks for "+k);
    const rows=[],gaps=[];
    for (const [i,g] of groups.entries()) {
      if (i>=viewLimits.questions) {gaps.push({q:g.q,error:"Question limit"});continue;}
      const pairs=observations(g,fields);
      try {
        const finding=proveReceiptViews(p,plan,g.q,fields,pairs,dir,i);
        confirmViews(finding,pairs);
        const matching=pairs.filter(({direct,lookup})=>same(direct,lookup)).length;
        rows.push({index:i,q:g.q,pairs:pairs.length,matching,...finding});
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.push({q:g.q,error:err.message.slice(0,160)});
      }
    }
    const r={status:rows.length?"analyzed":"open",digest:plan.digest,basis,histories:digest(groups),
      fields,rows,gaps,scope:"Same saved state, arguments and receipt. Both named paths commit and return views, with independent clocks and no intervening decision. Only public views."};
    return {...r,evidence:stamp(r)};
  } catch (err) {
    return {status:err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified",
      error:err.message.slice(0,200)};
  }
}

export function checkedReceiptViews(e,dir) {
  try {
    const r=e.receiptViews;
    if (r?.status!=="analyzed" || r.digest!==e.currentInduction.digest ||
        r.evidence!==stamp(r) || r.basis!==source(e,dir)) return [];
    const groups=questions(e,dir);
    if (r.histories!==digest(groups)) return [];
    for (const {q,index,pairs,matching,proof,all,outcomes,implications} of r.rows) {
      const g=groups[index],seen=observations(g,r.fields);
      if (!same(g.q,q) || seen.length!==pairs || !script(proof,"receipt-views-"+index,dir) ||
          matching!==seen.filter(({direct,lookup})=>same(direct,lookup)).length) return [];
      const anchors=implications.map(({path,value})=>({path,value}));
      const check=viewFindings(r.fields,anchors,proof.expected);
      if (!same({all,outcomes,implications},check)) return [];
      confirmViews(check,seen);
    }
    return r.rows;
  } catch {return [];}
}
