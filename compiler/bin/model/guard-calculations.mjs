// A rule may safely be false. Only ask if evaluating it can throw.
// The request was admitted before a reply. On this invocation the
// preceding rules must run successfully and accept, in source order.
import {constants} from "node:buffer";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ArithmeticError,RefinementError} from "../../../runtime/src/index.ts";
import {exchange,guardCoverage} from "./guard-evidence.mjs";
import {replayRules} from "./guard-calculation-replay.mjs";
import {atEverySend} from "./guard-calculation-source.mjs";
import {certifiedInputs,inductionPlan} from "./induction.mjs";
import {calculationPlan} from "./guard-provenance.mjs";
import {and} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {model} from "./solver-values.mjs";
import {solve} from "./source-prefix.mjs";
import {program} from "./upgrade-store.mjs";

const limits={bytes:4<<20,rules:128,examples:4};
const ask=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const key=(r)=>[r.name,r.line];
const stamp=({digest,rows,proof,replay})=>hash(JSON.stringify([digest,rows,proof,replay]));
const answer=([active,bad,within])=>active==="unsat"?"excluded":bad==="unsat"?"proved":
  within==="unsat"?"string-margin":"open";

// Every operand must be a literal, a wire field or the result of an
// earlier join. An unknown operand leaves the question open.
function textLimit({variables,strings,joins}) {
  if (!joins.length) return;
  const limit=constants.MAX_STRING_LENGTH;
  const sizes=new Map(strings.map((s,i)=>[String(i),[s.length,0]]));
  for (const v of variables) if (v.type==="string") sizes.set(v.id,[0,1]);
  const fits=[];
  let maxInput=limit;
  for (const [term,a,b] of joins) {
    if (!sizes.has(a) || !sizes.has(b) || sizes.has(term)) return;
    const [x,m]=sizes.get(a),[y,n]=sizes.get(b);
    const fixed=x+y,copies=m+n;
    if (!Number.isSafeInteger(fixed+copies) || fixed>limit) return;
    sizes.set(term,[fixed,copies]);
    if (copies) maxInput=Math.min(maxInput,Math.floor((limit-fixed)/copies));
    fits.push("(fitsText "+a+" "+b+")");
  }
  return {premise:and(fits),condition:{maxInput,limit,unit:"UTF-16 code units per exchange string"}};
}

function proposal(p,check,term) {
  const {operation,reply,readonly,expiry,query:q}=check;
  const request=q.variables.length?"(get-value ("+q.variables.map(v=>v.id).join(" ")+"))\n":"";
  const text=solve(q.smt+"(assert "+term+")\n(check-sat)\n"+request,limits,3000);
  if (!text.startsWith("sat")) return;
  const values=request?model(q,text.slice(3).trim()):{};
  const tuple=exchange(p,reply,values,q.queue);
  if (check.local) {
    const [subject,...rest]=Object.values(tuple.request);
    requireThat(subject!==undefined && !rest.length,"Expected one local task argument");
    tuple.request=subject;
  }
  const {context,request:payload,result,queue}=tuple;
  const {protocol}=p.machine;
  const cmd={kind:operation,payload,readonly,timeoutMs:1,...expiry?{safeUntilMs:1}:{}};
  protocol.context(context);
  if (result) {
    if (check.local) protocol.exchange(operation,payload,context);
    else protocol.command(cmd,context,queue);
  }
  try {
    if (result || check.local) protocol.exchange(operation,payload,context,result,queue);
    else protocol.command(cmd,context,queue);
  } catch (e) {
    if (e instanceof ArithmeticError || e instanceof RefinementError)
      return {tuple,name:e.name,message:e.message};
  }
}

// The layout and the solver query are separate inventories. In particular
// a guard on a local operation must never disappear into an empty result.
function localExchanges({machine,layout},locals) {
  const expected=new Set(),actual=[];
  const port=machine.local;
  for (const {operation,reply} of layout.rules??[]) {
    if (layout.operations[operation]?.mode!=="local") continue;
    requireThat(port?.role==="task" && port.operation===operation,"Missing local task interface");
    expected.add(operation);
    if (reply!==undefined) expected.add(operation+"::"+reply);
  }
  for (const {operation,reply,query,expiry,readonly} of locals) {
    const key=reply===null?operation:operation+"::"+reply;
    requireThat(port?.role==="task" && operation===port.operation && (reply===null || key===port.reply) &&
      !expiry && !readonly && !query?.queue,"Changed local task exchange");
    actual.push(key);
  }
  requireThat(same([...expected].sort(),actual.sort()),"Incomplete local rule inventory");
  return locals.map(check=>({...check,local:true}));
}

export function ruleQueries(p,checks,locals=[]) {
  guardCoverage([p,p],checks);
  const rules=p.layout.rules??[],groups=[];
  requireThat(rules.length>0 && rules.length<=limits.rules,"Expected one to 128 rules");
  for (const check of [...checks,...localExchanges(p,locals)]) {
    const {operation,reply,query}=check;
    const targets=rules.filter(r=>r.operation===operation && (r.reply??null)===reply);
    if (!targets.length) continue;
    requireThat(query?.oldRules && same(targets.map(key),query.oldRules.map(key)),
      check.reason??"Missing or reordered executable rule on "+operation);
    const prior=["oldTyped"],tests=[];
    for (const {name,line,safe,accepts} of query.oldRules) {
      requireThat(safe && accepts,"Missing calculation terms");
      const active=and(prior),bad=and([active,"(not "+safe+")"]);
      tests.push({row:{name,line,operation,reply,...check.local?{local:true}:{}},active,bad});
      prior.push(safe,accepts);
    }
    groups.push({check,tests,text:textLimit(query)});
  }
  requireThat(groups.reduce((n,g)=>n+g.tests.length,0)===rules.length,"Unlisted rule calculations");
  return groups;
}

export async function guardCalculations(compiler,file,digest,out,count,facts) {
  if (count===0) return;
  const result={status:"unavailable",digest,
    scope:"Evaluating enforce predicates on typed exchanges in source order. Earlier checks must accept. "+
      "A reply uses a previously admitted request. A protocol example need never be issued or delivered."};
  try {
    const p=await program(compiler,file,await program(compiler,file));
    requireThat(p.info.digest===digest && (count===undefined || p.info.enforcements===count),
      "Build or rule count changed before checking rule calculations");
    if (!p.info.enforcements) return;
    const raw=calculationPlan(compiler,file);
    requireThat(hash(raw.before)===digest && raw.before===raw.after,"Different rule calculation build");
    const groups=ruleQueries(p,raw.checks,raw.localChecks);
    let script="; Rule calculations on build SHA256 "+digest+"\n";
    for (const {check,tests,text} of groups) {
      script+="(reset)\n"+check.query.smt;
      if (text) script+="; Assuming "+JSON.stringify(text.condition)+"\n";
      for (const {row,active,bad} of tests)
        script+="; "+row.name+" L"+row.line+" activation, failure, failure within text limits\n"+
          ask(active)+ask(bad)+ask(text?and([bad,text.premise]):bad);
      requireThat(script.length<=limits.bytes,"Rule calculation budget exhausted");
    }
    const expected=solve(script,limits).split("\n");
    requireThat(expected.length===3*p.info.enforcements &&
      expected.every(x=>x==="sat" || x==="unsat"),"Incomplete rule calculation answers");
    const proof={digest:hash(script),expected};
    if (out) {
      proof.file="rule-calculations.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    const rows=[],pending=[];
    let attempts=0,refinements=0,plan,premises;
    const inputs=()=>premises??=certifiedInputs(plan,facts);
    for (const {check,tests,text} of groups) for (const test of tests) {
      const {row,bad}=test;
      row.status=answer(expected.slice(3*rows.length,3*rows.length+3));
      if (row.status==="string-margin") row.text=text.condition;
      if (row.status==="open" && attempts++<limits.examples) {
        try {row.protocol=proposal(p,check,bad);}
        catch (e) {row.gap=e.message.slice(0,160);}
      }
      if (row.status==="open" && refinements++<8) {
        try {
          plan??=inductionPlan(compiler,file,digest);
          const source=atEverySend(plan,check,test,out,rows.length,inputs);
          if (source) row.atSource=source;
          if (!check.local && (!source || source.induction)) pending.push({check,test});
        } catch(e) {row.sourceGap=e.message.slice(0,160);}
      }
      rows.push(row);
    }
    Object.assign(result,{proof,rows,status:rows.some(r=>!resolved(r,digest))?"incomplete":"proved"});
    if (plan && pending.length) {
      try {
        const replay=await replayRules(compiler,file,plan,pending);
        if (replay) result.replay=replay;
      } catch(e) {result.replayGap=e.message.slice(0,160);}
    }
    if (confirmedFailure(result.replay,rows,digest)) result.status="failed";
    result.evidence=stamp(result);
  } catch (e) {result.error=e.message.slice(0,180);}
  return result;
}

function resolved(row,digest) {
  if (row.status==="proved" || row.status==="excluded") return true;
  const s=row.atSource;
  return row.status==="open" && s?.digest===digest && s.sites?.length>0 &&
    /^[a-f0-9]{64}$/.test(s.assignments) && /^[a-f0-9]{64}$/.test(s.proof?.digest) &&
    same(s.proof.expected,["sat","unsat"]);
}

export function checkedRules(report,digest,count) {
  if (!digest || report?.digest!==digest || !Array.isArray(report.rows) ||
      !report.rows.length || report.rows.length!==count || report.evidence!==stamp(report) ||
      report.proof?.expected?.length!==count*3 || !/^[a-f0-9]{64}$/.test(report.proof.digest)) return;
  if (report.rows.some((r,i)=>r.status!==answer(report.proof.expected.slice(3*i,3*i+3)))) return;
  return report.rows;
}

function confirmedFailure(run,rows,digest) {
  const f=run?.firstFailure,last=f?.trace?.at(-1);
  if (run?.status!=="failed" || run.program?.digest!==digest || run.program.ignoredEnforcements!==0 ||
      f?.replayed!==true || !last || last.atMs!==f.atMs || f.step+1!==f.trace.length ||
      f.event!==(last.event?.kind??"init") || f.target?.kind!=="rule" ||
      !/^[a-f0-9]{64}$/.test(f.queryDigest)) return;
  const {operation,reply,label,line}=f.target;
  if (reply && f.event!==operation+"::"+reply) return;
  if (rows?.some(r=>r.status==="open" && r.operation===operation &&
      r.reply===reply && r.name===label && r.line===line)) return f;
}

export function includeRuleChecks(decisions,report,count) {
  if (!count || decisions.status==="unavailable") return decisions;
  const {status,summary,digest,scope,...details}=decisions;
  const rows=checkedRules(report,digest,count);
  const failure=confirmedFailure(report?.replay,rows,digest);
  if (failure && status!=="failed") {
    const {target,from,event,message}=failure;
    const where=from?from+" on "+event:"init";
    const why="Guarded SQLite reproduced a failure at "+where+". "+message+
      ". Search started at rule "+target.label+" on line "+target.line+".";
    return {status:"failed",summary:why.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu," ").slice(0,320),
      digest,scope,rules:report,...details,first:target,failure};
  }
  const unresolved=rows?.filter(r=>!resolved(r,digest));
  const suspect=unresolved?.find(r=>r.protocol)??unresolved?.find(r=>r.status==="open");
  const issued=rows?.filter(r=>r.atSource && resolved(r,digest)).length;
  const conditional=rows?.filter(r=>r.status==="string-margin").length;
  const excluded=rows?.filter(r=>r.status==="excluded").length;
  const complete=unresolved?.length===0;
  const note=!rows?"Incomplete rule analysis.":suspect?
    "Rule "+suspect.name+" at line "+suspect.line+(suspect.protocol?
      " threw on a typed exchange. Reachability unconfirmed.":" may fail during evaluation."):
    conditional?conditional+" rule "+(conditional===1?"calculation requires":"calculations require")+" string limits.":
    count+" rule "+(count===1?"calculation":"calculations")+" checked"+(excluded?" ("+excluded+" inactive)":"")+
      (issued?", "+issued+" safe on every issued request":"")+".";
  const first=suspect??rows?.find(r=>r.status==="string-margin");
  if (first && status!=="failed") details.first={line:first.line,label:first.name,status:first.status};
  // Keep the fixed envelope and trailing count table expected by the CLI.
  // In particular an incomplete rule inventory cannot turn into a pass.
  return {status:status==="proved" && !complete?"incomplete":status,
    summary:summary+" "+note,digest,scope,rules:report,...details};
}
