// Account for explicit remote handlers even if no public field ever
// copies their saved values. A rule needs all source exits, all their
// assignments and a separate committed example for each live case.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkAdmission,standaloneExamples,standaloneReply} from "./remote-admission.mjs";
import {checkCommit,finalCommit} from "./remote-commit.mjs";
import {remoteBounds,remoteTargets} from "./remote-examples.mjs";
import {fifoAnswers} from "./remote-fifo-exclusions.mjs";
import {bufferedExamples,checkBuffered} from "./remote-fifo-run.mjs";
import {remotePeer,checkRemotePeerExample} from "./remote-peer.mjs";
import {checkRemoteExample} from "./remote-replay.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {checkedTables} from "./reply-table-run.mjs";
import {solve} from "./source-prefix.mjs";

const id=(state,event)=>JSON.stringify([state,event]);
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const proved=r=>r.status==="proved";
const requests=c=>c.requests?.length??Number(!!c.queue);
const answers=(c,fifo)=>[...(c.fresh?.admission?.blocked??[]).map(()=>"sat"),
  ...c.fresh?.liveFlag?["sat","unsat"]:[],...(c.fresh?.absent??[]).flatMap(()=>["sat","unsat"]),
  ...(c.fresh?.pending??[]).flatMap(()=>["sat","unsat"]),
  ...c.cells.flatMap(x=>x.calculation?x.calculation.cases.map(()=>"sat"):["sat"]),
  ...(c.excluded??[]).map(()=>"unsat"),"unsat",...c.fresh?.fifo?fifoAnswers(fifo):[]];

function inventory(plan,p) {
  const {inputs}=replyInventory(plan,p);
  // A fresh invariant can use every incoming transition, including a
  // caller, a timer or init. Cross-check those handler keys as well.
  const {states,init}=p.machine.source;
  const dispatch=Object.entries(states).flatMap(([state,b])=>
    Object.entries(b.on).map(([event,line])=>[state,event,line]));
  const ordered=xs=>xs.map(x=>JSON.stringify(x)).sort();
  if (!same(ordered([[null,null,init],...dispatch]),ordered(plan.handlers.map(h=>[h.from,h.event,h.line]))))
    throw new CoverageError("Different handler inventory in the generated dispatch");
  const declared=inputs.filter(x=>x.handling==="on" && x.mode!=="local");
  const source=new Map(declared.map(x=>[id(x.state,x.event),x]));
  const jobs=[];
  for (const h of plan.handlers) {
    if (!p.machine.inputs.replies.has(h.event)) continue;
    const k=id(h.from,h.event), input=source.get(k);
    if (!input || input.line!==h.line || !h.routes.length) throw new CoverageError("Unlisted remote handler "+k);
    source.delete(k);
    jobs.push({h,row:{state:h.from,event:h.event,line:h.line,mode:input.mode,exits:h.routes.length,
      requests:h.routes.map(r=>r.sends.length),status:"open"}});
  }
  if (source.size || jobs.length!==declared.length) throw new CoverageError("Missing remote handler");
  return jobs;
}

// Only use the checked table's concrete inputs as suggestions. Both
// the proof and the entire SQLite history are independent of this hint.
function suggestions(hints,digest) {
  try {
    const tables=hints?.replyTables, checked=new Set(checkedTables(tables,digest));
    return (tables?.rows??[]).filter(x=>checked.has(x.claim)).flatMap(x=>x.samples.map(s=>s.trace));
  } catch { return []; }
}

function totals(rows) {
  const result={handlers:rows.length,exits:0,complete:0,examples:0,excluded:0,queued:0,alarms:0};
  for (const row of rows) {
    result.exits+=row.exits;
    if (!proved(row)) continue;
    result.complete++;
    result.examples+=row.examples.length;
    result.excluded+=row.claim.excluded?.length??0;
    result.queued+=row.claim.cells.reduce((n,c)=>n+requests(c),0);
    result.alarms+=row.claim.cells.filter(c=>c.arm).length;
  }
  return result;
}

function validate(row,digest) {
  const {claim:c,proof,examples,exits}=row;
  const targets=remoteTargets(c);
  const indices=new Set(c.cells.map(x=>x.index));
  const excluded=c.excluded??[];
  function ordered(x) {
    if (!c.requestSites) return !x.sites && row.requests[x.index]===requests(x);
    const active=x.requests??(x.queue?[x.queue]:[]);
    return row.requests[x.index]===c.requestSites.length && x.sites.length===active.length &&
      x.sites.every((j,i)=>Number.isSafeInteger(j) && (!i || x.sites[i-1]<j) &&
        same(c.requestSites[j],{operation:active[i].operation,kind:active[i].kind,line:active[i].line}));
  }
  requireThat(row.complete===true && c.state===row.state && c.event===row.event && c.line===row.line &&
    c.timer===false && !!c.fifo===!!c.boundary?.deferred.length && targets.length && targets.length===row.targets &&
    proof.digest && same(proof.expected,answers(c,row.fifoExclusions)) && same(examples.map(e=>e.target),targets),
    "Incomplete reply proof or examples");
  requireThat(row.requests.length===exits && same([...indices,...excluded.map(x=>x.index)].sort((a,b)=>a-b),
    Array.from({length:exits},(_,i)=>i)) &&
    c.cells.every(x=>!x.unknown.length && ordered(x)),
    "Missing reply exit, field or request");
  for (const e of examples) {
    if (c.peer) checkRemotePeerExample(c,e,digest);
    else checkRemoteExample(c,e);
    requireThat(e.source.readonly===(row.mode==="read"),"Different source operation mode");
  }
  checkAdmission(row);
  checkBuffered(row,digest);
  checkCommit(row,digest);
}

export async function remoteRules(compiler,file,digest,out,hints,peerFile) {
  const explored={decisions:0,stores:0};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    digest=plan.digest;
    if (!plan.replySchema.operations.some(op=>op.mode!=="local")) return;
    const p=await enforcedProgram(compiler,file), jobs=inventory(plan,p);
    if (!jobs.length) return;
    const rows=jobs.map(j=>j.row);
    const report={status:"analyzed",digest,rows,explored,bounds:remoteBounds,
      scope:"Explicit remote handlers, conditional on a matching validated reply committing. Fresh rows require creation by this program and exclude migration, imported, restored or replaced state and prior versions. Saved values refer to the state before this decision. Queuing a request does not guarantee dispatch.",
      limits:"Fresh SQLite examples with simulated adapters. Emissions are sampled. No claim about all reachable histories, delivery, progress or business intent. A local peer requires a matched build and a fresh assignment. The host verifier is simulated. Keyed replies remain open. Reply decisions precede caller replay. A separate FIFO induction, where proved, covers the final tag and new work at commit for any finite queue of the listed caller kinds, including which positions remain buffered. It assumes ordinary FIFO dispatch and atomic entry cancellation. A prefix proof adds the final values and first request payload. A fold proof checks each repeated update and last alarm."};
    const search={explored,cache:[],traces:suggestions(hints,digest)};
    const direct=standaloneExamples(compiler,file,plan,p,search);
    let fresh,link;
    for (const [i,{h,row}] of jobs.entries()) {
      if (i>=remoteBounds.rows) {
        row.reason="Handler budget reached";
        report.truncated=true;
        continue;
      }
      const gaps=new Set();
      try {
        // All handlers in one account share the same compiled partner.
        if (p.machine.local) link??=remotePeer(compiler,file,plan,p,peerFile,search);
        const bound=await link;
        let partition=bound ? bound.rule(h) : standaloneReply(plan,p,h);
        const unknown=partition.claim.cells.flatMap(c=>c.unknown.map(field=>({field,line:c.line})));
        if (unknown.length) {
          row.unknown=unknown;
          row.reason="Unresolved reply assignments";
          continue;
        }
        if (!bound && !fresh) {
          fresh=await enforcedProgram(compiler,file,p);
          if (!same(p.machine.source,fresh.machine.source) || !same(p.machine.inputs,fresh.machine.inputs) ||
            !same(p.machine.terminalTags,fresh.machine.terminalTags))
            throw new CoverageError("Changed generated dispatch in fresh reply build");
        }
        let examples;
        if (bound) examples=await bound.examples(h,partition.claim,gaps);
        else ({examples,partition}=await direct(fresh,h,partition,gaps));
        const {claim,expected}=partition;
        let {script}=partition;
        const fifo=await bufferedExamples(plan,p,fresh,claim,examples,explored,remoteBounds,gaps);
        const {buffered,fifoExclusions}=fifo;
        if (fifoExclusions) {
          claim.fresh={...claim.fresh,fifo:true};
          script+=fifo.script;
          expected.push(...fifoExclusions.proof.expected);
          requireThat(solve(script,remoteBounds)===expected.join("\n"),"Incomplete fresh FIFO proof");
        }
        const proof={digest:hash(script),expected};
        if (fifoExclusions) proof.fifo=hash(proof.digest+fifo.key);
        const result={...row,status:"proved",claim,examples,...buffered && {buffered},
          ...fifoExclusions && {fifoExclusions},targets:examples.length,complete:true,proof};
        validate(result,digest);
        if (out) {
          proof.file="remote-rule-"+(i+1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,result);
      } catch (e) {
        if (e instanceof RequestMismatch || e instanceof CoverageError) throw e;
        row.reason=e.message.slice(0,170);
        if (gaps.size) row.gaps=[...gaps];
      }
    }
    // Extra suffix trials must never displace a direct reply example.
    for (const [i,{h,row}] of jobs.entries()) if (proved(row) && row.buffered) {
      row.commit=await finalCommit(plan,p,fresh,h,row,explored,remoteBounds,out,i+1);
      if (row.fifoExclusions?.clock) checkBuffered(row,digest);
    }
    report.totals=totals(rows);
    return {...report,evidence:stamp(report)};
  } catch (e) {
    const disagreement=e instanceof RequestMismatch || e instanceof CoverageError;
    return {status:disagreement?"disagreement":"unverified",digest,error:e.message.slice(0,190)};
  }
}

export function checkedRemoteCoverage(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return;
  try {
    const {rows}=report;
    if (report.evidence!==stamp(report) || !same(report.totals,totals(rows)) ||
      new Set(rows.map(r=>id(r.state,r.event))).size!==rows.length) return;
    for (const r of rows) if (proved(r)) validate(r,digest);
    const complete=rows.filter(proved);
    if (!complete.every(r=>same(r.claim.peer,complete[0].claim.peer))) return;
    return report;
  } catch { return; }
}

export function checkedRemoteRules(report,digest) {
  return checkedRemoteCoverage(report,digest)?.rows.filter(proved)??[];
}
