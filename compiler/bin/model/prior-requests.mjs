// Would a fresh candidate request meet the earlier program's checks?
// Import a complete, independently compiled old request validator, never
// its expression in the new helper environment. The candidate's guard on
// the request under consideration is not a premise.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {admittedReplies} from "./admitted-replies.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {guardEquations,guardPlan,requestPlan} from "./guard-provenance.mjs";
import {cells} from "./guard-terms.mjs";
import {wordTable} from "./guard-words.mjs";
import {inductionPlan} from "./induction.mjs";
import {and} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {priorExamples} from "./prior-request-run.mjs";
import {priorQueue,checkPriorQueue} from "./prior-queue.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const bounds={occurrences:96,ms:10000,bytes:4<<20};
const test=term=>"(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const seal=({evidence,...report})=>hash(JSON.stringify(report));
function check(ok,reason) { if (!ok) throw new CoverageError(reason); }

function inventory(old,current,raw,plan) {
  check(raw.before===raw.after && hash(raw.before)===old.info.digest,"Different previous request build");
  guardCoverage([old,old],raw.checks,{allRequests:true});
  const calls=raw.localRequests??[], local=old.machine.local;
  if (local?.role==="task") {
    check(calls.length===1 && calls[0].operation===local.operation && calls[0].reply===null &&
      !calls[0].expiry && !calls[0].readonly,"Missing or ambiguous prior local request");
  } else check(!calls.length,"Unexpected prior local request");
  const targets=[...raw.checks.filter(c=>c.reply===null),...calls.map(c=>({...c,local:true}))];
  const rules=[],excluded=[];
  for (const {operation,name,line,reply,from} of old.layout.rules??[]) {
    const mode=old.layout.operations[operation]?.mode;
    const reason=reply!==undefined?"reply":mode==="emit"?"emit":from?"queue":null;
    if (reason) excluded.push({operation,name,line,reason});
    else rules.push({operation,name,line});
  }
  const rows=[];
  for (const [operation,group] of Map.groupBy(rules,r=>r.operation)) {
    const target=targets.find(c=>c.operation===operation), mode=old.layout.operations[operation]?.mode;
    check(target && current.layout.operations[operation]?.mode===mode,"Missing or changed operation "+operation);
    const blocked=excluded.some(c=>c.operation===operation && c.reason==="queue");
    const row={operation,mode,rules:group,status:"open",occurrences:[]};
    const jobs=[];
    for (const h of plan.handlers) for (const [exit,r] of h.routes.entries()) for (const [position,s] of r.sends.entries()) {
      if (s.operation!==operation) continue;
      check(s.kind===mode,"Changed request mode");
      const record={from:h.from,event:h.event,handler:h.line,exit,position,line:s.line,status:"open"};
      row.occurrences.push(record);
      jobs.push({h,r,s,record});
    }
    if (!jobs.length) row.reason="No candidate construction";
    else if (blocked) row.reason="Requires an assigned queue";
    else if (!target.query) row.reason=target.reason??"Missing prior request projection";
    rows.push({row,target,jobs});
  }
  return {excluded,rows};
}

function question(plan,target,eq,{h,r,s,record},out,index) {
  const query=target.query;
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...eq.strings])];
  const context=cells("context",plan.context,h.vars);
  const part=linkedRequest([{...target,query:{...query,strings:eq.strings}}],s,context,strings,index);
  requireThat(context.size===Object.keys(plan.context).length && !Object.keys(s.slots).length &&
    same(Object.keys(s.shape).sort(),Object.keys(s.fields).sort()) &&
    part.linked.length===context.size+Object.keys(s.shape).length &&
    h.domain && h.valid && r.when && s.when,"Incomplete old request or candidate inputs");
  record.linked=part.linked;
  // The only extra facts allowed are expressions independently found at
  // every candidate construction of this operation, including retries.
  // Never assume a successful old validator, or even the old type domain.
  const relations=eq.assertions.map(term=>part.namespace(term));
  const header=(part.joined?wordTable(strings):"")+part.header;
  const active=and([h.domain,h.valid,r.when,s.when]);
  const script="; Candidate "+s.operation+" L"+s.line+" at "+(h.event??"init")+
    " exit "+record.exit+" position "+record.position+"\n"+
    "; Prior "+part.linked.join(" ")+"\n"+plan.smt+header+
    "; Can it occur in the projection? Can the earlier checks accept? Can they refuse?\n"+
    test(active)+test(and([active,...relations,part.condition]))+test(and([active,...relations,part.denied]));
  const answers=solve(script,bounds,3000).split("\n");
  requireThat(answers.length===3 && answers.every(x=>x==="sat" || x==="unsat"),"Incomplete old request comparison");
  record.proof={digest:hash(script),expected:answers};
  if (out) {
    record.proof.file="prior-request-"+index+".smt2";
    writeFileSync(join(out,record.proof.file),script,{flag:"wx"});
  }
  const [possible,accepted,refused]=answers;
  if (possible==="unsat") record.reason="No active assignment";
  else if (refused==="unsat" && accepted==="sat") record.status="proved";
  else record.reason=refused==="sat"?"The projection permits a refusal":"No linked assignment";
  if (possible!=="sat" || accepted==="unsat" && refused==="unsat") return;
  const denial=refused==="sat";
  return {h,header,strings,denial,goal:and([r.when,s.when,...relations,denial?part.denied:part.condition])};
}

export async function priorRequests(compiler,files,{digests,out,peer}={}) {
  const report={status:"unverified",bounds,rows:[],
    scope:"Earlier request checks on each fresh candidate construction, if reached and evaluated. Uses typed inputs, admitted incoming replies where listed and candidate expressions common to all sends.",
    limits:"Trusts the compiler projections and Z3. No promise of reachability, delivery, answers, recipient behavior or old state. A solver model alone cannot show an actual refusal."};
  try {
    const [before,after]=files, previous=await enforcedProgram(compiler,before);
    const writer=previous.machine.local?.role==="writer";
    if (!previous.layout.rules?.some(r=>r.reply===undefined && (writer || !r.from) &&
      ["read","write","local"].includes(previous.layout.operations[r.operation]?.mode))) return;
    const old=await enforcedProgram(compiler,before,previous), current=await enforcedProgram(compiler,after);
    // This compiler check also requires structurally compatible protocols.
    const pair=guardPlan(compiler,files);
    report.digests=[old.info.digest,current.info.digest];
    check(same(report.digests,[hash(pair.before),hash(pair.after)]) &&
      (!digests || same(digests,report.digests)),"Build changed during earlier request comparison");
    if (writer) {
      await priorQueue(compiler,files,old,current,report,out,peer);
      report.status="analyzed";
      report.evidence=seal(report);
      return report;
    }
    const raw=requestPlan(compiler,before);
    const source=inductionPlan(compiler,after,current.info.digest,{events:true});
    const replies=admittedReplies(compiler,after,source,current,{task:true});
    const plan=replies?.plan??source;
    if (replies) report.afterAdmission=replies.evidence;
    const exchange=inductionPlan(compiler,after,current.info.digest,{exchange:true});
    const {rows,excluded}=inventory(old,current,raw,plan);
    report.excluded=excluded;
    report.rows=rows.map(g=>g.row);
    requireThat(!plan.gaps.length && !exchange.gaps.length,"Incomplete candidate projection");
    const until=performance.now()+bounds.ms;
    let index=0;
    for (const group of rows) {
      const {row,target,jobs}=group;
      if (row.reason) continue;
      try {
        const eq=target.local?{strings:target.query.strings,assertions:[],fields:[]}:guardEquations(exchange,target);
        if (eq.lines) check(same(eq.lines,[...new Set(jobs.map(j=>j.s.line))].sort((a,b)=>a-b)),
          "Different candidate sites in the two projections");
        row.common=eq.fields;
        group.targets=[];
        for (const job of jobs) try {
          requireThat(index<bounds.occurrences && performance.now()<until,"Earlier request budget exhausted");
          const targetCase=question(plan,target,eq,job,out,index++);
          if (targetCase) group.targets.push(targetCase);
        } catch (e) {
          if (e instanceof CoverageError) throw e;
          job.record.reason=e.message.slice(0,160);
        }
        if (row.occurrences.every(x=>x.status==="proved")) row.status="proved";
      } catch (e) {
        if (e instanceof CoverageError) throw e;
        row.reason=e.message.slice(0,160);
      }
    }
    await priorExamples(compiler,files,old,current,plan,rows,report,peer);
    // A source-wide result also needs a positive control. One example
    // establishes that the operation can be issued, never that every
    // syntactic occurrence can be reached.
    for (const row of report.rows) if (row.status==="proved" && !row.example?.prior.accepted) {
      row.status="open";
      row.reason="No fresh request confirmed by both protocols";
    }
    report.status="analyzed";
    report.evidence=seal(report);
  } catch (e) {
    if (e instanceof RequestMismatch || e instanceof CoverageError) report.status="disagreement";
    report.error=e.message.slice(0,190);
  }
  return report;
}

export function checkedPriorRequests(report,digests) {
  try {
    if (report?.status!=="analyzed" || digests?.length!==2 || !digests.every(Boolean) ||
        !same(digests,report.digests) || report.evidence!==seal(report)) return [];
    const rows=report.rows;
    if (!rows.length || new Set(rows.map(r=>r.operation)).size!==rows.length) return [];
    for (const row of rows) {
      requireThat(row.rules.length && row.rules.every(r=>r.operation===row.operation),"Unexpected prior rule");
      if (report.assigned) {checkPriorQueue(row,report);continue;}
      if (row.status==="proved") requireThat(row.example?.prior.accepted && row.example.inputs?.length &&
        row.example.operation===row.operation && row.occurrences.length && row.occurrences.every(c=>
        c.status==="proved" && c.proof?.digest && same(c.proof.expected,["sat","sat","unsat"])),
        "Incomplete proof of a prior request");
      if (row.status==="refused") requireThat(row.example?.prior.accepted===false && row.example.inputs?.length &&
        row.example.operation===row.operation,"Missing concrete earlier refusal");
    }
    return rows;
  } catch {return [];}
}

export const releaseDigests=e=>["previous","current"].map(k=>{
  const plan=e[k+"Induction"]?.digest,run=e[k+"Executions"]?.program?.digest;
  if (plan && run && plan!==run) return;
  return plan??run;
});

export async function comparePriorRequests(compiler,files,e,out,peer) {
  if (e.compatibility?.status!=="compatible" || e.previous?.automatic?.omittedRuntimeRules===0) return;
  const ids=releaseDigests(e);
  if (!ids.every(Boolean)) return;
  const result=await priorRequests(compiler,files,{digests:ids,out,peer});
  if (result) e.priorRequests=result;
}

export function earlierRows(e) {
  return checkedPriorRequests(e.priorRequests,releaseDigests(e));
}

export function priorRequestLines(e,value,compact=false) {
  const rows=earlierRows(e);
  if (!rows.length) return !compact && e.priorRequests?.status==="unverified" ?
    ["Earlier request checks remain open. "+e.priorRequests.error] : [];
  const rejected=rows.filter(r=>r.status==="refused");
  const proved=rows.filter(r=>r.status==="proved");
  const open=rows.length-rejected.length-proved.length;
  const summary="Earlier request checks · "+proved.length+"/"+rows.length+" operations proved on fresh paths, "+
    rejected.length+" refused in replay, "+open+" open.";
  const lines=compact?[]:[summary];
  for (const {operation,example} of rejected.slice(0,compact?1:3)) {
    const {prior,context,baseline}=example;
    const guard=prior.rule?.name??prior.error;
    const args=Object.entries(context).filter(([,x])=>Number.isSafeInteger(x));
    const input=example.advanced?"After the first caller resumed, ":
      args.length===1?"At "+args[0][0]+" "+value(args[0][1])+", ":"";
    const detail=baseline?" ("+baseline.change.path+" "+value(baseline.change.before)+" → "+value(baseline.change.after)+")":"";
    const rejection=prior.rule?"Old rule "+guard+" rejected it.":"Earlier checks raised "+guard+".";
    // Two tickets can carry equal records. Only distinguish the callers
    // when SQLite assigned distinct records and the next one is known.
    const args0=example.advanced && example.inputs.find(x=>x.instance===context.batch && x.event==="Init")?.args;
    const first=args0?.tail?.tag==="Some" && same(args0.tail.value,example.queue.head) &&
      !same(args0.head,args0.tail.value) && args0.head && typeof args0.head==="object" &&
      Object.keys(example.request??{}).find(k=>same(example.request[k],args0.head));
    if (first) lines.push("Caller 2 was next. "+operation+"."+first+" still held caller 1’s record. "+rejection);
    else lines.push(input+"SQLite queued "+operation+detail+". "+rejection);
  }
  return lines;
}
