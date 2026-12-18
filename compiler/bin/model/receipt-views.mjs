// A pair of guarded replays identifies a question. It supplies no
// restriction on the clock, arguments or states in the proof.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {checkedScript,checkViewBasis,matchedReceipt,viewBasis} from "./receipt-evidence.mjs";
import {checkedAsymmetry} from "./receipt-asymmetry.mjs";
import {question} from "./receipt-equation.mjs";
import {checkedViewFields,proveReceiptViews,viewFindings,viewLimits} from "./receipt-view-proof.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const digest=x=>hash(JSON.stringify(x));
function questions(e,dir) {
  const groups=new Map(),add=(s,loss)=>{
    const q=question(s),key=JSON.stringify(q);
    for (const x of [s,s.control].filter(Boolean)) {
      matchedReceipt(s,x,loss);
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
  const scalar=(type,v)=>type==="Int"?Number.isSafeInteger(v):typeof v===(type==="Bool"?"boolean":"string");
  const read=x=>fields.map(({path,type,inner})=>{
    const v=visible(x.ending,path);
    const valid=type!=="Option"?scalar(type,v):same(v,{tag:"None"}) ||
      (v?.tag==="Some" && scalar(inner,v.value) && same(v,{tag:"Some",value:v.value}));
    requireThat(valid,"Missing displayed value "+path);
    return v;
  });
  return samples.flatMap(s=>[s,s.control].filter(Boolean).map(x=>({direct:read(x.direct),lookup:read(x.recovered)})));
}

export function confirmViews(row,pairs) {
  const {all,outcomes,implications}=row;
  const check=(result,equal)=>result==="open" || (result==="equal")===equal;
  for (const {direct:a,lookup:b} of pairs) {
    if (!check(all,same(a,b)) || outcomes.some(({relation},i)=>!check(relation,same(a[i],b[i]))))
      throw new RequestMismatch("The two committed displays contradict their proved relationship.");
    for (const {path,value,directToLookup,lookupToDirect} of implications) {
      const i=outcomes.findIndex(o=>o.path===path);
      if ((directToLookup && same(a[i],value) && !same(b[i],value)) ||
          (lookupToDirect && same(b[i],value) && !same(a[i],value)))
        throw new RequestMismatch("The two committed values of "+path+" contradict a proved implication.");
    }
  }
}

export async function receiptViews(compiler,file,e,dir) {
  if (![e.receiptPaths,e.reopenedReceipts,e.receiptAsymmetry].some(r=>r?.status==="sampled")) return;
  try {
    const basis=viewBasis(e,dir),groups=questions(e,dir);
    if (!groups.length) return;
    const p=await enforcedProgram(compiler,file);
    const plan=inductionPlan(compiler,file,e.currentInduction.digest,{views:true});
    const fields=checkedViewFields(plan,p);
    checkViewBasis(plan,e.currentInduction);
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
        r.evidence!==stamp(r) || r.basis!==viewBasis(e,dir)) return [];
    const groups=questions(e,dir);
    if (r.histories!==digest(groups)) return [];
    for (const {q,index,pairs,matching,proof,all,outcomes,implications} of r.rows) {
      const g=groups[index],seen=observations(g,r.fields);
      if (!same(g.q,q) || seen.length!==pairs || !checkedScript(proof,"receipt-views-"+index,dir) ||
          matching!==seen.filter(({direct,lookup})=>same(direct,lookup)).length) return [];
      const anchors=implications.map(({path,value})=>({path,value}));
      const check=viewFindings(r.fields,anchors,proof.expected);
      if (!same({all,outcomes,implications},check)) return [];
      confirmViews(check,seen);
    }
    return r.rows;
  } catch {return [];}
}
