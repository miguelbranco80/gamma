// One sufficient caller action everywhere outside a proved numeric
// wait. Neither side restricts how the idle checkpoint was reached.
// Earlier replay can change the saved values. No queued input may
// remain when this action starts.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {classIncludes} from "./caller-classes.mjs";
import {discharge} from "./caller-strategy-proof.mjs";
import {callerExamples} from "./caller-strategy-run.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {requestChecks} from "./event-admission.mjs";
import {holds,numeric} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const inverse={"==":"!=","!=":"==","<":">=","<=":">",">":"<=",">=":"<"};
const stamp=({tag,closed},{evidence,...body})=>hash(JSON.stringify([tag,closed,body]));

function outside({facts,wider}) {
  if (!wider && facts?.length!==1) return;
  const [f]=facts;
  const {key,value,op}=wider?.condition??{...f,op:f.equal?"==":"!="};
  if (Number.isSafeInteger(value) && inverse[op] && /^(saved|start)(\.|$)/.test(key) && !key.includes("#"))
    return {key,op:inverse[op],value};
}

function region(h,when) {
  const {key,op,value}=when;
  requireThat(numeric(h.shape[key]) && h.vars[key],"Missing numeric wait field");
  const goal=holds(h.vars,{a:key,op,b:value});
  const eligible=({context,state})=>op==="=="?
    observed({start:context,saved:state.value},key)===value:classIncludes(when,{context,state});
  return {goal,when,eligible};
}

export async function callerComplement(compiler,file,p,fresh,row,until,out,index) {
  const {closed,tag}=row, when=outside(closed);
  const {machine:m,layout,info:{digest}}=p;
  // Only this one handler runs from a quiet tag. Other states can
  // defer, including the destination. Exclude emissions and local work.
  if (!when || m.local || m.keyedReplies?.size || m.source.states[tag].defer.length ||
      Object.values(layout.operations).some(o=>!["read","write"].includes(o.mode))) return;
  const plan=inductionPlan(compiler,file,digest,{events:true});
  requireThat(fresh.info.digest===digest && !plan.gaps.length,"Incomplete caller complement inventory");
  let checks;
  const requests=()=>checks??=requestChecks(compiler,file,plan,{allRequests:true});
  const gaps=new Set();
  for (const h of plan.handlers) {
    if (h.from!==tag || !closed.callers.includes(h.event) || h.ambient?.clock!==null) continue;
    const scope=region(h,when);
    check(!scope.eligible(closed.sample.before),"Wait sample outside its proved class");
    for (const [i,r] of h.routes.entries()) {
      if (performance.now()>=until) return;
      if ((!r.sends.length && !m.terminalTags.has(r.to)) ||
          r.entered && plan.entryTimers.some(t=>t.state===r.to)) continue;
      let rule;
      try { rule=discharge(p,plan,h,i,requests,false,scope).discover(()=>performance.now()<until); }
      catch (e) { if (e instanceof RequestMismatch) throw e; continue; }
      if (!rule) continue;
      const chains=new Map([[tag,{clock:rule.clock,rules:[rule]}]]);
      const {examples,explored}=await callerExamples({...p,views:{}},{...fresh,views:{}},plan,chains,gaps,scope);
      const example=examples.get(tag);
      if (!example) continue;
      check(scope.eligible(example.before),"Caller replay did not start outside the wait");
      // Reconstruct the obligations for this one assignment. Only the
      // third query may assume any concrete prefix, input or result.
      const part=discharge(fresh,plan,h,i,requests,false,scope).certificate(rule,example);
      const wait=(closed.wider??closed).proof.digest;
      const script="; Outside wait "+wait+" · "+JSON.stringify(when)+"\n"+part.script;
      const answers=solve(script,{bytes:8<<20}).split("\n");
      requireThat(answers.length===3 && answers.every(x=>x==="sat" || x==="unsat"),
        "Incomplete caller complement certificate");
      check(same(answers,part.expected),"Caller complement and SQLite disagree");
      const proof={digest:hash(script),expected:part.expected};
      if (out) {
        proof.file="caller-otherwise-"+index+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
      const report={status:"proved",digest,when,rule,example,proof,explored,
        scope:"One sufficient call at any valid idle checkpoint of this tag meeting the condition, including after replay. No outstanding request, active timer or deferred input.",
        conditions:"Fresh instance on this build. A legal clock, known fields, no event ID, intervening input or extra host checks. Enough IDs, revisions, storage and memory. Trust compiler, runtime, SQLite and Z3.",
        limit:"A caller need never act. Queuing does not ensure delivery or completion. Terminal can include failure."};
      return {...report,evidence:stamp(row,report)};
    }
  }
}

export function otherwiseText(row,digest) {
  const r=row.otherwise;
  if (!digest || r?.digest!==digest || r.status!=="proved" || r.evidence!==stamp(row,r) ||
      !same(r.proof.expected,["sat","unsat","sat"]) || !same(outside(row.closed),r.when)) return;
  const {key,op,value}=r.when, {event,values,effect}=r.rule;
  const symbol=op==="!=" && value===Number.MAX_SAFE_INTEGER?"<":
    op==="!=" && value===Number.MIN_SAFE_INTEGER?">":op==="=="?"=":op;
  const args=values.map(({field,value,from,shift})=>field.replace(/^input\./,"")+" = "+
    (from??JSON.stringify(value))+(shift===1?" + 1":shift===-1?" - 1":"")).join(", ");
  const call=event+(args?"("+args+")":"");
  const result=effect.kind==="terminal"?"finishes in "+effect.to:
    "queues "+effect.requests.map(q=>q.operation).join(", ");
  return "At any idle "+row.tag+" with "+key+" "+symbol+" "+value+", "+call+" "+result+".";
}
