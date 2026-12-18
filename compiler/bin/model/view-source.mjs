// Check the projected public answer against a second evaluation of the
// declared view on the same saved fields. This trusts the post-state.
// A locally satisfiable route need not have a history.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {scalarAnswers,withCoverage} from "./guard-source.mjs";
import {comparisonHeader,declarations,term} from "./guard-query.mjs";
import {active,and,bind,conditions,fields,sort,typeOf} from "./guard-reference.mjs";
import {hash,same} from "./load.mjs";

const cache=new Map();
function check(test,message) {
  if (!test) throw new CoverageError("Public view translation mismatch · "+message);
}

function query(plan,h,r,view,arm,row) {
  const source=arm.source;
  if (!source || h.openGuard || !r.views) return;
  const {inputs,result,value}=source;
  if (!result.length) return;
  const saved=new Map(),scope=new Map(),definitions=[],missing=[];
  for (const [key,type] of inputs) {
    const present=Object.hasOwn(r.updates,key);
    if (!present) missing.push(key);
    const id=present?term(r.updates[key]):type==="Bool"?"false":"0";
    saved.set(key,{type:typeOf(type),id,safe:"true"});
  }
  // A constructor may omit its inactive payload. A missing field can
  // only use a filler if the enclosing tags always make it irrelevant.
  const omitted=missing.map(key=>active(saved,key));
  if (omitted.some(test=>!test || test==="true")) return;
  const complete=and(...omitted.map(test=>"(not "+test+")"));
  if (arm.binding) bind(scope,arm.binding,fields(saved,"saved"));
  const define=(type,body)=>{
    const name="v"+definitions.length;
    definitions.push("(define-fun "+name+" () "+sort(type)+" "+body+")");
    return name;
  };
  const {validate,actual}=conditions(plan,define);
  const admitted=validate(inputs,saved);
  if (!admitted) return;
  const schema=new Map(result.map(([k,t])=>[k.slice(view.length),typeOf(t)]));
  const values=actual(value,scope,plan.guardFunctions.module,0,schema);
  const answer=new Map(values.map(([path,v])=>[view+path,v]));
  const valid=validate(result,answer);
  if (!valid || answer.size!==result.length) return;
  const differences=[],unprojected=[],paths=new Map();
  for (const [key,type] of result) {
    const selected=active(answer,key);
    if (!selected) return;
    if (!Object.hasOwn(r.views.fields,key)) {
      if (selected==="true") return;
      unprojected.push(selected);
      continue;
    }
    check(r.views.shape[key]===typeOf(type),"wrong type for "+key+" at "+row.at);
    const wrong=define("Bool",and(selected,"(distinct "+answer.get(key).id+" "+term(r.views.fields[key])+")"));
    paths.set(wrong,key);
    differences.push(wrong);
  }
  if (!differences.length) return;
  // Check path feasibility separately. A contradiction or a view that
  // always fails cannot give evidence for an equality of returned values.
  const path=and(term(h.domain),term(h.valid),term(r.when));
  const success=and(...admitted,...values.map(([,v])=>v.safe),...valid);
  const wrong="(or "+differences.join(" ")+")";
  // An asserted path may expose a conflict. It cannot be a premise of
  // agreement. Repeat the comparison without any handler assumptions.
  const script=[...definitions,"(push 1)","(assert "+path+")","(check-sat)",
    "(assert "+success+")","(check-sat)",
    "(assert "+and(complete,wrong)+")","(check-sat)","(pop 1)",
    "(assert (or (not "+complete+") "+and(success,"(or "+[wrong,...unprojected].join(" ")+")")+"))",
    "(check-sat)"].join("\n")+"\n";
  const text=definitions.some(d=>d.includes("(appendText "));
  function witness(header) {
    const ask=[header,...definitions,"(assert "+and(path,success,complete,wrong)+")",
      "(check-sat)","(get-value ("+differences.join(" ")+"))"].join("\n")+"\n";
    const model=scalarAnswers(ask)??"";
    return paths.get(/\((v\d+) true\)/.exec(model)?.[1])??"projected result";
  }
  return {row,script,text,witness};
}

export function checkSourceViews(plan,out) {
  return withCoverage(()=>compare(plan,out));
}

function compare(plan,out) {
  declarations(plan);
  const views=plan.viewReads?.views;
  check(Array.isArray(views),"missing view inventory");
  check(same(views.map(v=>[v.view,Array.isArray(v.result)?v.result[0]:v.result]),
    plan.replySchema.views),"view inventory");
  const rows=[],queries=[],unwritten=[];
  for (const {view,arms} of views) {
    const byState=new Map(arms.map(a=>[a.state,a]));
    check(arms.length===byState.size && same([...byState.keys()].sort(),plan.states.map(s=>s.tag).sort()),
      "state inventory for "+view);
    const unused=new Set(byState.keys());
    for (const [handler,h] of plan.handlers.entries()) for (const [route,r] of h.routes.entries()) {
      const arm=byState.get(r.to),state=plan.states.find(s=>s.tag===r.to);
      check(arm && state,"unknown state "+r.to);
      unused.delete(r.to);
      const at=view+" in "+r.to+" L"+arm.line+" after "+(h.event??"init")+" L"+r.line;
      const row={at,handler,route,terminal:state.terminal,status:"open"};
      rows.push(row);
      const q=query(plan,h,r,view,arm,row);
      if (q) queries.push(q);
    }
    for (const state of unused) unwritten.push({view,state});
  }
  const summary={pairs:rows.length,checked:0,open:rows.length,infeasible:0,noResult:0,rows,unwritten};
  if (!queries.length) return summary;
  const header=comparisonHeader(plan,queries);
  const script=header+queries.map(q=>"(push 1)\n"+q.script+"(pop 1)\n").join("");
  if (script.length>16<<20) return summary;
  const digest=hash(script),answers=cache.get(digest)??scalarAnswers(script)?.split(/\s+/);
  if (!answers) return summary;
  for (const [i,{row,witness}] of queries.entries()) {
    if (answers[i*4+2]==="sat") check(false,witness(header)+" disagrees with the source for "+row.at);
  }
  if (answers.length!==4*queries.length || answers.some(a=>!["sat","unsat","unknown"].includes(a))) return summary;
  for (const [i,{row,text}] of queries.entries()) {
    row.answer=4*i;
    const [path,success,difference,unrestricted]=answers.slice(row.answer,row.answer+4);
    if (path==="unsat") row.status="infeasible";
    else if (path==="sat" && success==="unsat" && unrestricted==="unsat") row.status="no result";
    else if (path==="sat" && success==="sat" && difference==="unsat" && unrestricted==="unsat") {
      row.status="checked";
      if (text) row.text="consistent concatenations";
      summary.checked++;
    }
  }
  summary.infeasible=rows.filter(r=>r.status==="infeasible").length;
  summary.noResult=rows.filter(r=>r.status==="no result").length;
  summary.open=rows.length-summary.checked-summary.infeasible-summary.noResult;
  if (cache.size>=32) cache.clear();
  cache.set(digest,answers);
  summary.proof={digest,expected:[...answers]};
  if (out) {
    summary.proof.file="source-views.smt2";
    writeFileSync(join(out,summary.proof.file),script,{flag:"wx"});
  }
  return summary;
}
