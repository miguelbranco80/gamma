// Compare every earlier reply predicate on its own. The protocol can
// prove a conditional guarantee about admitted answers, never that an
// adapter will send such an answer, or that the answer is truthful.
import { isolated } from "../core/solver.mjs";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {defineProtocol} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {admission,exchange} from "./guard-evidence.mjs";
import {priorReplyPlan} from "./guard-provenance.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {releaseDigests} from "./prior-requests.mjs";
import {localReplies} from "./prior-reply-local.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {remoteReplies} from "./prior-reply-run.mjs";
import {model} from "./solver-values.mjs";
import {solve} from "./source-prefix.mjs";

const bounds={bytes:4<<20,ms:12000};
const key=({operation,reply,name,line})=>({operation,reply,name,line});
const seal=({evidence,...report})=>hash(JSON.stringify(report));
const goals={
  common:["(and oldAccepts newAccepts)",true,true],
  denied:["(and oldTyped (not newAccepts))",undefined,false],
  weaker:["(and oldAccepts (not newAccepts))",true,false],
};
function check(ok,reason) {if (!ok) throw new CoverageError(reason);}

export function validateReply(protocol,row,{context,request,result,queue}) {
  return admission(()=>{
    protocol.context(context);
    protocol.exchange(row.operation,request,context,result,queue);
  });
}

function boundary(target,row,protocols,current,out,index) {
  const q=target.query;
  requireThat(q,target.reason??"No retained reply projection");
  const vars=q.variables.map(v=>v.id);
  requireThat(vars.every((x,i)=>x==="x"+i) && new Set(q.variables.map(v=>v.field)).size===vars.length,
    "Incomplete reply inputs");
  const script=q.smt+Object.entries(goals).map(([name,[expr]])=>
    "; "+name+"\n" + isolated(expr)).join("");
  const answers=solve(script,bounds,2500).split("\n");
  requireThat(answers.length===3 && answers.every(a=>a==="sat" || a==="unsat"),"Incomplete reply comparison");
  const proof={digest:hash(script),answers:Object.fromEntries(Object.keys(goals).map((k,i)=>[k,answers[i]]))};
  if (out) {
    proof.file="prior-reply-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  // A model is a possible boundary exchange, not a reachable program
  // decision. Require the original generated predicates to confirm it.
  for (const [name,[expr,accepted,prior]] of Object.entries(goals)) {
    if (proof.answers[name]!=="sat") continue;
    const found=solve(q.smt+"(assert "+expr+")\n(check-sat)\n"+
      (vars.length?"(get-value ("+vars.join(" ")+"))\n":""),bounds,2500);
    requireThat(vars.length?found.startsWith("sat\n"):found==="sat","Incomplete reply model");
    const tuple=exchange(current,target.reply,vars.length?model(q,found.slice(4)):{},q.queue);
    if (row.role!=="remote") {
      const [subject,...rest]=Object.values(tuple.request);
      requireThat(subject!==undefined && !rest.length,"Expected one local subject");
      tuple.request=subject;
    }
    const replay=Object.fromEntries(Object.entries(protocols).map(([k,v])=>[k,validateReply(v,row,tuple)]));
    const ok=replay.typed.accepted && (accepted===undefined || replay.current.accepted===accepted) &&
      replay.prior.accepted===prior;
    if (q.joins?.length) requireThat(ok,"Abstract text answer could not be confirmed");
    check(ok,"Reply projection and executable validators disagree");
    proof[name]={...tuple,...replay};
  }
  row.boundary=proof;
  if (!proof.common || proof.weaker) return;
  row.from=proof.denied?"enforcement":"types";
  if (row.role==="remote") row.status="implied";
}

const rules=p=>(p.layout.rules??[]).filter(r=>r.reply!==undefined);
export async function priorReplies(compiler,files,{out,digests,peer}={}) {
  const report={status:"unverified",bounds,rows:[],
    scope:"Earlier reply requirements, one at a time. Assumes a typed earlier request and a request admitted by the candidate. Incoming checks govern acceptance. Local source proofs additionally require the indicated fresh linked builds and atomic subject matching.",
    limits:"Trusts the compiler projections and Z3. A protocol example need not be reachable. A simulated service can echo false data. No guarantee about an actual provider, verifier, progress, migrated rows or delivery."};
  try {
    const [before,after]=files, previous=await enforcedProgram(compiler,before);
    if (!rules(previous).length) return;
    const old=await enforcedProgram(compiler,before,previous);
    const current=await enforcedProgram(compiler,after,await enforcedProgram(compiler,after));
    const raw=priorReplyPlan(compiler,files);
    report.digests=[old.info.digest,current.info.digest];
    check(same([hash(raw.before),hash(raw.after)],report.digests) && (!digests || same(digests,report.digests)),
      "Build changed during reply comparison");
    const earlier=rules(old),jobs=[],remote=[];
    check(same(raw.checks.map(key),earlier.map(key)),"Missing earlier reply predicate");
    const deadline=performance.now()+bounds.ms;
    const typed=defineProtocol({...current.layout,rules:(current.layout.rules??[]).filter(r=>r.reply===undefined)});
    for (const [i,target] of raw.checks.entries()) {
      const {operation,reply}=target, mode=old.layout.operations[operation]?.mode;
      const role=mode==="local"?current.machine.local?.role:"remote";
      check(["read","write","local"].includes(mode) && current.layout.operations[operation]?.mode===mode &&
        Object.hasOwn(current.layout.operations[operation].replies,reply) && role &&
        (role==="remote" || current.machine.local.reply===operation+"::"+reply),"Missing reply interface");
      const row={...key(target),role,status:"open"};
      report.rows.push(row);
      const prior=defineProtocol({...old.layout,rules:[earlier[i]]});
      try {
        requireThat(performance.now()<deadline,"Reply proof budget exhausted");
        boundary(target,row,{typed,current:current.machine.protocol,prior},current,out,i+1);
        if (role!=="remote") jobs.push({target,row,prior,index:i+1});
        else if (row.boundary.weaker) remote.push({row,prior});
      } catch (err) {
        if (err instanceof CoverageError) throw err;
        row.reason=err.message.slice(0,180);
      }
    }
    if (jobs.length) await localReplies(compiler,after,current,jobs,report,{out,peer,deadline,validateReply});
    if (remote.length) await remoteReplies(compiler,files,current,remote,report,{peer,deadline,validateReply});
    report.status="analyzed";
    report.evidence=seal(report);
  } catch (e) {
    if (e instanceof CoverageError || e instanceof RequestMismatch) report.status="disagreement";
    report.error=e.message;
  }
  return report;
}

export function checkPriorReplies(report,digests) {
  requireThat(report.status==="analyzed" && report.rows.length && same(report.digests,digests) &&
    report.evidence===seal(report),"Incomplete prior reply evidence");
  for (const row of report.rows) {
    if (row.status==="open") continue;
    const {boundary:b,local:l,example:e}=row;
    requireThat(b?.digest && row.reply && row.name,"Missing earlier reply rule");
    if (row.status==="implied") {
      requireThat(b.common?.prior.accepted && b.common?.current.accepted && b.answers.weaker==="unsat" &&
        (row.from==="enforcement" && b.denied?.prior.accepted===false ||
        row.from==="types" && b.answers.denied==="unsat"),"Missing reply implication");
    } else if (row.status==="committed") {
      requireThat(l?.digest && l.sites.length && l.proof===row.from && e?.prior.accepted,
        "No confirmed local source or accepted example");
    } else requireThat(row.status==="refused" && b.weaker && e?.prior.accepted===false,
      "No confirmed earlier refusal");
    if (row.role==="remote" && row.status==="refused") requireThat(e?.current?.status==="Settled" &&
      e.replayed && e.command.kind===row.operation && e.event.kind===row.operation+"::"+row.reply,
      "Missing confirmed remote reply");
    if (row.role!=="remote") requireThat(report.local?.[row.role]?.compiled===digests[1] &&
      report.local.writer.compiled===e?.writer?.digest && e.operation===row.operation &&
      e.input.event.kind===row.operation+"::"+row.reply,"Missing committed local reply");
  }
  return report;
}

export async function comparePriorReplies(compiler,files,e,out,peer) {
  const digests=releaseDigests(e);
  if (e.compatibility?.status!=="compatible" || e.previous?.automatic?.omittedRuntimeRules===0 ||
      !digests.every(Boolean)) return;
  const result=await priorReplies(compiler,files,{digests,out,peer});
  if (result) e.priorReplies=result;
}

export function earlierReplies(e) {
  try {
    const report=checkPriorReplies(e.priorReplies,releaseDigests(e));
    for (const role of ["task","writer"]) {
      const digest=report.local?.[role]?.compiled;
      const other=[e.recovery?.local?.[role]?.compiled,e.priorRequests?.[role==="task"?"caller":"writer"]];
      if (digest && other.some(b=>b && digest!==b)) return [];
    }
    return report.rows;
  } catch {return [];}
}

export function priorReplyLines(e,compact=false) {
  const rows=earlierReplies(e);
  if (!rows.length) return !compact && e.priorReplies?.status==="unverified" ?
    ["Earlier reply checks remain open. "+e.priorReplies.error] : [];
  const count=status=>rows.filter(r=>r.status===status).length;
  const lines=compact?[]:["Earlier reply checks · "+count("committed")+" follow from the linked Writer, "+
    count("implied")+" hold at admission, "+count("refused")+" refused in replay, "+count("open")+" open."];
  for (const row of rows.filter(r=>r.status==="refused").slice(0,compact?1:3))
    lines.push("SQLite committed a simulated "+row.operation+"::"+row.reply+" answer that failed the earlier "+row.name+" check.");
  if (!compact) for (const row of rows.filter(r=>r.status==="committed")) {
    const basis={source:"Writer decisions",incoming:"Writer decisions and incoming checks",
      writer:"Writer decisions and its reply checks"};
    lines.push(row.name+" follows from "+basis[row.from]+" and the original caller subject.");
  }
  if (!compact) lines.push("A matching answer does not establish the provider’s claim.");
  return lines;
}
