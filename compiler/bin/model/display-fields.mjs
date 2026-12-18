// A public view can copy the right saved field while the decision stored
// the wrong value. Compose the lexical copy with every assignment entering
// its terminal state in a named reply handler. No field names imply intent.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { decision,commitStep } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { and,numeric,or } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { checkedLaunchFields } from "./launch-fields.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault,inputsFor,substitute,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals,solve } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const limits={...prefixLimits,steps:7,paths:12,perGoal:4,assignments:10,rows:6,sources:18,stores:24};
const query=goal=>"(push 1)\n(assert "+goal+")\n(check-sat)\n(pop 1)\n";
const input=k=>k==="input" || k.startsWith("input.");
const display=k=>k.replace(/^input\b/,"reply").replace(/^saved\b/,"prior");
const path=(base,parts)=>[base,...parts].join(".");
const confirm=(ok,message)=>{ if (!ok) throw new RequestMismatch(message); };

function* jobs(plan,copies) {
  for (const copy of copies) {
    const {state:to,view,from:fields,to:parts,variant,line}=copy;
    if (variant!==null || copies.filter(c=>c.state===to && c.view===view && same(c.to,parts)).length!==1) continue;
    const target=plan.states.find(s=>s.tag===to);
    if (!target?.terminal) continue;
    const stored=path("saved",fields), field=path(view,parts);
    const type=target.shape[stored];
    if (!numeric(type) && type!=="String" && type!=="Bool") continue;
    for (const h of plan.handlers) {
      const {from,event}=h;
      if (!from || !event.includes("::") ||
          plan.handlers.filter(t=>t.from===from && t.event===event).length!==1) continue;
      const routes=h.routes.filter(r=>r.to===to);
      if (!routes.length || !routes.every(r=>r.entered && r.when && r.updates[stored])) continue;
      const sources=Object.keys(h.vars).filter(k=>!k.includes("#") &&
        (input(k) || k.startsWith("start.") || k==="saved" || k.startsWith("saved.")) &&
        (h.shape[k]===type || numeric(type) && numeric(h.shape[k])));
      if (!sources.some(input)) continue;
      const row={from,event,to,view,field,stored,line,type,assignments:routes.map(r=>r.line),status:"open"};
      yield {row,h,routes,sources};
    }
  }
}

// First select one equality. Rebuild the final query without any sampled
// inputs, reachable-state hypotheses or proposed equalities as premises.
function prove(plan,{row,h,routes,sources}) {
  requireThat(h.domain && h.valid && sources.length<=limits.sources,"Incomplete inputs or too many alternatives");
  const conflict=k=>or(routes.map(r=>and([r.when,"(distinct "+h.vars[k]+" "+r.updates[row.stored]+")"])));
  const reaches=or(routes.map(r=>r.when));
  const head="; "+row.event+" in "+row.from+" -> "+row.to+"\n; "+row.field+" reads "+row.stored+
    " at L"+row.line+"\n"+plan.smt+"(assert "+h.domain+")\n";
  const answers=solve(head+sources.map(k=>query(conflict(k))).join(""),limits).split("\n");
  requireThat(answers.length===sources.length && answers.every(a=>a==="sat" || a==="unsat"),"Incomplete equality checks");
  const matches=sources.filter((_,i)=>answers[i]==="unsat");
  requireThat(matches.length===1,"No unique equality across all entering branches");
  const [source]=matches;
  const probe=input(source) ? source : sources.find(input);
  const goal=and([reaches,...(probe===source ? [] : ["(distinct "+h.vars[probe]+" "+h.vars[source]+")"])]);
  const proof=head+"; Nonempty commit domain. Separate reply and proposed value when applicable.\n"+
    query(and([h.valid,goal]))+"; Any conflicting assignment? "+h.vars[source]+" = "+source+"\n"+query(conflict(source));
  requireThat(solve(proof,limits)==="sat\nunsat","Cannot certify displayed value");
  return {source,probe,goal,proof};
}

function alternate(x) {
  if (typeof x==="string") return ["B","A","",x+"-1"];
  if (typeof x==="boolean") return [!x];
  return [x+1,x-1,0,1,2].filter(Number.isSafeInteger);
}

// Build two histories with an identical prefix and exactly one changed
// field on the same reply to the same request. Validate both before replay.
function pair(p,row,claim,steps,gaps) {
  let frame;
  const trace=[];
  for (const s of steps.slice(0,-1)) {
    const choice=inputsFor(p,s,frame,gaps).find(i=>valid(p,i));
    if (!choice || (frame?.state.tag??null)!==s.from) return;
    const next=decision(p,frame,choice);
    if (next.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred || next.frame?.state.tag!==s.to) return;
    trace.push(choice);
    frame=next.frame;
  }
  if (frame?.state.tag!==row.from) return;
  for (const last of inputsFor(p,steps.at(-1),frame,gaps)) {
    if (!last.event?.attemptId) continue;
    const value=observed({input:last.event.payload},claim.probe);
    if (value===undefined) continue;
    const paths=[];
    for (const v of new Set([value,...alternate(value)])) {
      const event={...last.event,payload:substitute(last.event.payload,{[claim.probe]:v},["input"])};
      const end={...last,event};
      if (!valid(p,end)) continue;
      try {
        const next=decision(p,frame,end);
        if (next.steps.length===1 && next.frame?.state.tag===row.to && !next.steps[0].ignored && !next.steps[0].deferred)
          paths.push([...trace,end]);
      } catch (e) {
        if (!fault(e) && !(e instanceof ContractError)) throw e;
        gaps.add(e.name);
      }
      if (paths.length===2) return paths;
    }
  }
}

// Compare the complete transferred payload, the stored value and a fresh
// generated view read from the terminal envelope. Check every prior command.
export async function replayDisplay(p,fresh,row,claim,path) {
  return scriptedRun(fresh,async run=>{
    let frame;
    const issued=[],trace=[];
    for (const input of path) {
      const prior=frame && run.state();
      confirm(same(prior,frame?.state),"Different saved data before reply");
      const next=decision(p,frame,input);
      const delivered=await commitStep(run,{...next,input});
      checkCommands(run,issued,next);
      trace.push({atMs:input.atMs,...delivered});
      frame=next.frame;
      const state=run.state();
      confirm(same(state,frame.state),"Different state after public decision");
      if (input!==path.at(-1)) continue;
      confirm(prior.tag===row.from && delivered.event?.kind===row.event && state.tag===row.to &&
        fresh.machine.terminalTags.has(row.to) && same(delivered.event.payload,input.event.payload) &&
        run.calls.some(c=>c.attemptId===input.event.attemptId),"Missing delivered reply or terminal target");
      const variables={saved:prior.value,start:trace[0].init,input:delivered.event.payload};
      const expected=observed(variables,claim.source), changed=observed(variables,claim.probe);
      const saved=observed({saved:state.value},row.stored);
      const answer=fresh.views[row.view](state);
      const shown=observed({[row.view]:answer},row.field);
      confirm(changed!==undefined && expected!==undefined && expected===saved && expected===shown,
        "Generated view or saved value contradicts "+row.field+" = "+display(claim.source));
      // Keep the handoff from this exact history. A separate request
      // example may use a different context or a different attempt.
      const call=run.calls.find(c=>c.attemptId===delivered.event.attemptId);
      return {trace,changed,expected,shown,answer,
        ...claim.probe==="input" && claim.source.startsWith("start.") && {call}};
    }
  });
}

export async function displayFields(compiler,file,digest,projection,out) {
  const copies=projection?.viewCopies;
  if (!copies?.length) return;
  const rows=[],gaps=new Set(),explored={stores:0};
  const report={status:"analyzed",scope:"If the named reply commits the indicated terminal transition and the view returns a value, the displayed field equals the identified input.",
    limits:"Direct lexical view copies, scalar assignments, selected replies. Trust the compiler projection and Z3. Equal values can have different business meanings. Examples use simulated adapters.",
    bounds:limits,explored,rows};
  try {
    const plan=inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    requireThat(same(copies,plan.viewCopies),"View copies changed since control analysis");
    requireThat(!plan.gaps.length,"Incomplete source projection");
    let p,fresh;
    for (const job of jobs(plan,plan.viewCopies)) {
      if (rows.length>=limits.rows) { gaps.add("display fields"); break; }
      const {row,h}=job;
      const index=rows.length;
      rows.push(row);
      try {
        const claim=prove(plan,job);
        p??=await enforcedProgram(compiler,file);
        requireThat(p.info.digest===plan.digest && !p.machine.local,"Changed program or local peer");
        fresh??=await program(compiler,file,p);
        const search={explored:{assignments:0}},omitted=new Set();
        for (const {steps} of proposals(plan,[{h,goal:claim.goal}],search,omitted,limits)) {
          if (explored.stores+2>limits.stores) { gaps.add("display stores"); break; }
          try {
            const paths=pair(p,row,claim,steps,omitted);
            if (!paths) continue;
            const samples=[];
            for (const path of paths) {
              explored.stores++;
              samples.push(await replayDisplay(p,fresh,row,claim,path));
            }
            const [a,b]=samples;
            confirm(a.changed!==b.changed && same(a.trace.slice(0,-1),b.trace.slice(0,-1)),
              "Reply examples have a different prefix or the same input");
            row.samples=samples;
            break;
          } catch (e) {
            if (e instanceof RequestMismatch) throw e;
            omitted.add(e.message.slice(0,100));
          }
        }
        if (!row.samples) for (const g of omitted) gaps.add(g);
        requireThat(row.samples,"No two confirmed replies on one history");
        const proof={digest:hash(claim.proof),expected:["sat","unsat"]};
        if (out) {
          proof.file="display-"+index+".smt2";
          writeFileSync(join(out,proof.file),claim.proof,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",source:claim.source,probe:claim.probe,proof});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,160);
      }
    }
    if (!rows.length) return;
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,160);
    for (const row of rows) row.status="open";
  }
  if (rows.some(r=>r.samples?.[0]?.call)) report.handoffs=hash(JSON.stringify([report.digest,rows]));
  return {...report,gaps:[...gaps]};
}

// The same immutable input supplies a request field and a terminal
// view field. That equation chooses the question, even when the names
// differ and all the sample request arguments happen to coincide.
export function answeredDisplays(e) {
  const r=e.displayFields;
  if (r?.status!=="analyzed" || !r.digest || r.digest!==e.currentInduction?.digest ||
      !r.handoffs || r.handoffs!==hash(JSON.stringify([r.digest,r.rows]))) return [];
  const commands=checkedLaunchFields(e), lines=[];
  for (const row of r.rows) {
    if (row.status!=="proved" || row.probe!=="input" || !row.source.startsWith("start.") ||
        !row.proof?.digest || !same(row.proof.expected,["sat","unsat"]) || row.samples?.length!==2) continue;
    const [operation,tag]=row.event.split("::");
    const sent=commands.filter(c=>c.operation===operation && c.witness);
    if (sent.length!==1) continue;
    const fields=sent[0].stable.filter(f=>f.b===row.source && f.type===row.type);
    const [a,b]=row.samples;
    if (fields.length!==1 || !a.call || !same(a.call,b.call) || a.changed===b.changed ||
        !same(a.trace.slice(0,-1),b.trace.slice(0,-1))) continue;
    const key=fields[0].a;
    if (!row.samples.every(({trace,call,changed,expected,shown,answer})=>{
      const reply=trace.at(-1).event;
      return reply?.kind===row.event && call.kind===operation && call.attemptId===reply.attemptId &&
        call.claimGen===reply.claimGen && changed===reply.payload && shown===expected &&
        observed({start:trace[0].init},row.source)===shown && observed({sent:call.payload},key)===shown &&
        observed({[row.view]:answer},row.field)===shown;
    })) continue;
    const {changed,shown}=row.samples.find(s=>s.changed!==s.shown);
    lines.push("SQLite · "+operation+" sent "+key.slice(5)+"="+JSON.stringify(shown)+". "+
      tag+"("+JSON.stringify(changed)+") → "+row.to+", "+row.field+"="+JSON.stringify(shown)+".");
  }
  return lines;
}

export function displayLines(report,digest,brief=false) {
  if (report?.status==="disagreement") return ["Display replay disagreed · "+report.error];
  if (!digest || report?.status!=="analyzed" || report.digest!==digest) return [];
  const lines=[];
  for (const row of report.rows) {
    if (row.status!=="proved" || row.samples?.length!==2) continue;
    const claim="Proved · If "+row.event+" takes "+row.from+" → "+row.to+", a successful read gives "+row.field+" = "+display(row.source)+".";
    const example="SQLite · "+display(row.probe)+" → "+row.field+" · "+
      row.samples.map(s=>JSON.stringify(s.changed)+" → "+JSON.stringify(s.shown)).join(", ")+".";
    if (brief) {
      if (claim.length<=126) return [claim];
    } else lines.push(claim,"  "+example);
  }
  return lines;
}
