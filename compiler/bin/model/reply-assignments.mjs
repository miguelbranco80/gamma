// Prove how one remote reply fills the saved fields that a view copies.
// A display rule alone describes a snapshot. The decision still has to
// put the right value in that snapshot, including on every alternative.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {formulaReader} from "./decision-formula.mjs";
import {show} from "./decision-formula-text.mjs";
import {testText,valueText} from "./event-rule-text.mjs";
import {remoteRule} from "./event-rules.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {computed} from "./option-expressions.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {assignmentBounds,confirmAssignments} from "./reply-assignment-run.mjs";
import {checkedTables} from "./reply-table-run.mjs";

const stamp=(digest,{proof,...row})=>hash(JSON.stringify([digest,row,proof?.digest,proof?.expected,proof?.file]));
const path=({view,to})=>[view,...to].join(".");
const key=({state,event})=>JSON.stringify([state,event]);

// A single return can use the same test to choose a status and detail.
// Keep the exact source exit in both alternatives. The final query must
// still prove the split, the string atoms and every other assignment.
export function textChoice(plan,h,cells,all=false) {
  if (cells.length!==1 || h.routes.length!==1) return;
  const [cell]=cells, dest=plan.states.find(s=>s.tag===cell.to);
  const route=h.routes[cell.index], send=route.sends[0];
  const fields=cell.unknown.filter(k=>all ? (dest.shape[k]??send?.shape[k])==="String" :
    dest.shape[k]==="String" && plan.viewCopies.some(c=>
      c.state===cell.to && c.variant===null && ["saved",...c.from].join(".")===k));
  if (!fields.length) return;
  const read=formulaReader(plan,h);
  const options=fields.map(k=>read.term(route.updates[k]??send?.fields[k]));
  const test=options[0]?.[1];
  if (!options.every(x=>x?.[0]==="ite" && same(x[1],test))) return;
  function suggest(x) {
    if (x?.[0]==="word") return {word:x};
    if (x?.[0]==="field" && x[2]==="string") return {key:x[1]};
    requireThat(Number.isSafeInteger(x) && typeof plan.strings[x]==="string","Unsupported string choice");
    return {literal:plan.strings[x]};
  }
  return [2,3].map(i=>({...cell,condition:{rule:[i===2?test:["not",test]]},
    values:[...cell.values,...fields.map((field,j)=>({field,type:"String",value:suggest(options[j][i])}))],
    unknown:cell.unknown.filter(k=>!fields.includes(k))}));
}

// Only already checked copy paths participate. An arbitrary expression,
// an unmatched variant, or a missing field never supplies an equation.
function outputs(plan,p,cell) {
  const assignments=[];
  for (const copy of plan.viewCopies) {
    if (copy.state!==cell.to || copy.variant!==null) continue;
    const field=["saved",...copy.from].join(".");
    const matches=cell.values.filter(v=>v.field===field);
    requireThat(matches.length===1 && typeof p.views[copy.view]==="function",
      "Unresolved saved value for "+path(copy)+" in "+cell.to);
    const [assignment]=matches;
    const some=copy.to.at(-1)==="value" && plan.viewOptions.some(x=>x.state===cell.to &&
      x.variant===null && x.view===copy.view && x.tag==="Some" && same(x.to,copy.to.slice(0,-1)));
    assignments.push({view:copy.view,to:some ? copy.to.slice(0,-1) : copy.to,some,line:copy.line,...assignment});
  }
  requireThat(new Set(assignments.map(path)).size===assignments.length,"Ambiguous public copy");
  return assignments;
}

export async function replyAssignments(compiler,file,digest,projection,tables,out) {
  if (!projection?.viewCopies?.length) return;
  const rows=[], explored={decisions:0,stores:0,changes:0};
  const report={status:"analyzed",rows,explored,bounds:assignmentBounds,
    scope:"Direct public copies after this matching remote reply commits and the view succeeds. saved is the prior payload, next is the committed payload, input is the reply and start is the immutable context.",
    limits:"Individual handler proofs and fresh SQLite examples. No claim about delivery, eligibility, reachability of every value, later inputs or host formatting. Excludes deferred replay, local peers and keyed replies."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    report.digest=plan.digest;
    // Tests and the standalone audit can pass a second induction plan.
    // The ordinary CLI instead supplies the independent control table.
    const options=projection.viewOptions!==undefined ? same(plan.viewOptions,projection.viewOptions) :
      same(plan.viewOptions.filter(computed),projection.viewOptionExpressions) &&
      plan.viewOptions.every(r=>r.variant!==null || r.tag!=="Some" || computed(r) ||
        projection.views?.[path(r)+".tag"]?.[r.state]==="Some");
    requireThat(same(plan.viewCopies,projection.viewCopies) && options,
      "Changed source view copies or option constructors");
    const targets=new Set(plan.viewCopies.filter(c=>c.variant===null).map(c=>c.state));
    const jobs=plan.handlers.filter(h=>h.event?.includes("::") && h.routes.some(r=>targets.has(r.to)));
    if (!jobs.length) return;
    const p=await enforcedProgram(compiler,file);
    const proved=new Set(checkedTables(tables,plan.digest));
    const suggestions=(tables?.rows??[]).filter(r=>proved.has(r.claim)).flatMap(r=>r.samples);
    let fresh;
    for (const h of jobs) {
      if (rows.length>=assignmentBounds.rows) { report.truncated=true; break; }
      const row={state:h.from,event:h.event,line:h.line,status:"open"};
      rows.push(row);
      const gaps=new Set();
      try {
        const {claim,script,expected,excluded}=remoteRule(plan,p,h,textChoice);
        // Each infeasible route adds its own unsat query. Preserve the
        // original index and line inside the sealed reply evidence.
        if (excluded) claim.excluded=excluded;
        const copies=claim.cells.map(c=>outputs(plan,p,c));
        requireThat(copies.some(xs=>xs.length),"No public scalar assignment");
        fresh??=await enforcedProgram(compiler,file,p);
        const examples=await confirmAssignments(plan,p,fresh,h,claim,copies,suggestions,explored,gaps);
        const proof={digest:hash(script),expected};
        if (out) {
          proof.file="reply-assignment-"+(rows.length-1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",claim,copies,examples,proof});
        proof.evidence=stamp(plan.digest,row);
      } catch(e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,170);
        if (gaps.size) row.gaps=[...gaps];
      }
    }
  } catch(e) {
    report.status=e instanceof RequestMismatch?"disagreement":"unverified";
    report.error=e.message.slice(0,170);
    for (const r of rows) r.status="open";
  }
  return report;
}

export function checkedAssignments(report,digest) {
  if (!digest || digest!==report?.digest || report.status!=="analyzed") return [];
  if (!Array.isArray(report.rows)) return [];
  const rows=report.rows.filter(r=>r?.status==="proved");
  if (rows.some(r=>typeof r.event!=="string" || typeof r.state!=="string")) return [];
  const unique=new Set(rows.map(key));
  if (rows.length!==unique.size) return [];
  const valid=r=>r.proof?.digest && r.proof.evidence===stamp(digest,r) &&
    r.claim.state===r.state && r.claim.event===r.event && r.claim.cells.length===r.copies.length &&
    r.claim.cells.every((c,i)=>r.examples.some(e=>!e.change && e.case===i && e.state.tag===c.to)) &&
    same(r.proof.expected,[...r.claim.cells.map(()=>"sat"),
      ...(r.claim.excluded??[]).map(()=>"unsat"),"unsat"]);
  const operation=r=>JSON.stringify([r.state,r.event.split("::")[0]]);
  const stale=new Set(rows.filter(r=>!valid(r)).map(operation));
  return rows.filter(r=>!stale.has(operation(r)));
}

// If the public equation reads a prior field, also show what proved
// replies put there. These remain separate, single-step equations.
function priorFields(rows) {
  const wanted=new Set();
  for (const {state,copies} of rows) {
    const add=key=>{ if (/^saved(\.|$)/.test(key)) wanted.add(state+"."+key); };
    function visit(expr) {
      if (!Array.isArray(expr)) return;
      if (expr[0]==="field") add(expr[1]);
      else expr.forEach(visit);
    }
    function value(v) {
      if (v.key) add(v.key);
      if (v.flag) { add(v.flag); value(v.yes); value(v.no); }
      visit(v.formula ?? v.word);
    }
    for (const copy of copies.flat()) value(copy.value);
  }
  return wanted;
}

function when(condition) {
  if (condition.rule) return show(["and",...condition.rule]);
  const clause=xs=>xs.map(x=>testText(x)).join(" and ");
  if (condition.all) return clause(condition.all);
  if (condition.otherwise.length===1) {
    const [xs]=condition.otherwise;
    const inverse={"==":"!=","!=":"==","<":">=",">":"<=","<=":">",">=":"<"};
    if (xs.length===1 && inverse[xs[0].op]) return testText({...xs[0],op:inverse[xs[0].op]});
    return "not ("+clause(xs)+")";
  }
  return "not ("+condition.otherwise.map(xs=>"("+clause(xs)+")").join(" or ")+")";
}

function equation(copy) {
  const x=valueText(copy.value,copy.type);
  return path(copy)+" = "+(copy.some?"Some("+x+")":x);
}

// A state name can stand in for the longer condition only when every
// path to it from this handler gives the very same equation.
export function assignmentSummary(report,digest,brief=false) {
  const rows=checkedAssignments(report,digest), all=[], wanted=priorFields(rows);
  for (const {state,event,claim,copies} of rows) {
    const groups=new Map();
    const cells=claim.cells.map((c,i)=>{
      const prior=c.values.filter(v=>wanted.has(c.to+"."+v.field) && !copies[i].some(x=>x.field===v.field));
      const extra=prior.map(v=>({...v,view:"next",to:v.field.split(".").slice(1)}));
      return {to:c.to,condition:c.condition,values:[...copies[i],...extra]};
    });
    for (const [to,parts] of Map.groupBy(cells,p=>p.to)) {
      for (const copy of parts[0].values) {
        if (!parts.every(p=>p.values.some(v=>same(v,copy)))) {
          // Never shorten away the condition or print half the alternatives.
          const choices=parts.map(p=>p.values.find(v=>path(v)===path(copy)));
          if (brief || !choices.every(Boolean) || parts.some(p=>!p.condition)) continue;
          for (const [i,p] of parts.entries()) {
            const line=state+" · "+event+" → "+to+" · if "+when(p.condition)+" · "+equation(choices[i])+".";
            all.push({line,priority:0});
          }
          continue;
        }
        const text=equation(copy);
        const signature=JSON.stringify([copy.view,copy.to,copy.some,copy.type,copy.value]);
        if (!groups.has(signature)) groups.set(signature,{text,copy,tags:[]});
        groups.get(signature).tags.push(to);
      }
    }
    for (const {text,copy,tags} of groups.values()) {
      const line=state+" · "+event+" → "+tags.join("/")+" · "+text+".";
      if (!brief || line.length<=126 && line.replace(/\s+/g," ")===line)
        all.push({line,priority:copy.view==="next" ? -1 : copy.value.formula ? 3 :
          /^input(\.|$)/.test(copy.value.key) ? 2 : copy.value.key?.startsWith("start.") ? 1 : 0});
    }
  }
  return (brief?all.sort((a,b)=>b.priority-a.priority).slice(0,1):all).map(r=>r.line);
}
