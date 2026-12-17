// One question per declared public field and reply tag, independent of
// which proof searches ran. Never credit half an answer. Every possible
// case, including a literal fallback, needs a source for the same field.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {committedAnswers,committedLines} from "./reply-committed-read.mjs";
import {foldAnswers,foldAnswerLine} from "./reply-fold.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkedAssignments} from "./reply-assignments.mjs";
import {freshReplyStates,replyBoundary} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {remoteCaller} from "./reply-table-local.mjs";
import {checkedTaskReads} from "./reply-task-reads.mjs";
import {checkedHelpers} from "./reply-helpers.mjs";
import {checkedLocalReads} from "./reply-local-reads.mjs";
import {checkedVariants} from "./reply-variants.mjs";
import {checkedPublicTables,checkedTables} from "./reply-table-run.mjs";

const path=f=>[f.view,...f.to].join(".");
const key=r=>JSON.stringify([r.state,r.event]);
const group=r=>JSON.stringify([r.state,r.operation,path(r.field)]);
const sameField=(a,b)=>a.view===b.view && same(a.to,b.to);
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const scalar=x=>typeof x==="string" || typeof x==="boolean" || Number.isSafeInteger(x);

function literal(plan,field,tag) {
  const matches=r=>r.state===tag && sameField(r,field);
  if (field.type==="Option") {
    const cells=plan.viewOptions.filter(matches);
    if (cells.length!==1 || cells[0].variant!==null) return;
    const [{tag:name,literal:value,line}]=cells;
    if (name==="None") return {line,value:{tag:name}};
    if (name==="Some" && scalar(value)) return {line,value:{tag:name,value}};
  } else {
    const cells=plan.viewConstants.filter(matches);
    if (cells.length===1 && scalar(cells[0].value)) return {line:cells[0].line,value:cells[0].value};
  }
}

// A condition proof can supply the split for a second field. Where a
// branch uses a literal, also compare that literal to every saved read
// from the assignment replay. No implied None from a missing equation.
function assignmentAnswer(plan,field,row) {
  if (!row.copies.some(xs=>xs.some(c=>sameField(c,field)))) return;
  const cases=[];
  let copied=false;
  for (const [index,cell] of row.claim.cells.entries()) {
    const hits=row.copies[index].filter(c=>sameField(c,field));
    if (hits.length===1 && hits[0].some===(field.type==="Option")) {
      cases.push({index,to:cell.to,copy:hits[0].line});
      copied=true;
    } else {
      const fixed=literal(plan,field,cell.to);
      if (hits.length || !fixed) return;
      for (const example of row.examples) if (example.case===index &&
        !same(observed(example.views,path(field)),fixed.value))
        throw new RequestMismatch("Different literal in a reply example for "+path(field));
      cases.push({index,to:cell.to,...fixed});
    }
  }
  if (copied) return {method:"assignment",cases};
}

function answer(plan,p,row,handler,tables,saved) {
  const {field,state,event,operation,handling,mode}=row;
  const open=reason=>({method:"open",reason});
  if (handling==="ignore") return {...open("ignored reply"),status:"ignored"};
  if (handling!=="on") return open(handling+" reply");
  if (field.unsupported) return open(field.unsupported);
  const matches=tables.filter(t=>t.operation===operation);
  const t=matches.find(t=>sameField(t.field,field));
  if (t) return {method:"table"};
  if (mode==="local") return open("local delivery");
  if (saved) {
    const result=assignmentAnswer(plan,field,saved);
    if (result) return result;
  }

  // Recover constant outcomes even if no decision table was proposed.
  // Use all branches, even impossible ones, unless an exact proof gives
  // the partition. A later handler must not be able to change the answer.
  if (!handler?.routes.length || plan.gaps.length || p.machine.keyedReplies?.size ||
      !remoteCaller(p,operation,[handler])) return open("unsupported reply boundary");
  try { replyBoundary(plan,p,state,[handler]); }
  catch (e) { return open(e.message.slice(0,160)); }
  const peer=matches[0], entry=peer?.entries.find(e=>e.event===event);
  const states=entry?.cells.map(c=>c.state) ?? saved?.claim.cells.map(c=>c.to) ?? handler.routes.map(r=>r.to);
  const cases=[];
  for (const to of new Set(states)) {
    const fixed=literal(plan,field,to);
    if (!fixed) return open("no complete assignment for "+to);
    cases.push({to,...fixed});
  }
  if (!cases.length) return open("missing destinations");
  if (cases.every(c=>same(c.value,cases[0].value))) return {method:"constant",cases};
  if (peer || saved) return {method:"partition",via:peer ? path(peer.field) : "assignment",cases};
  return open("different answers without a proved condition");
}

export function countReplies(plan,p,e) {
  const {inputs,fields,rows,gaps}=replyInventory(plan,p), digest=plan.digest;
  const tables=checkedTables(e.replyTables,digest);
  const assignments=checkedAssignments(e.replyAssignments,digest);
  const visible=checkedPublicTables(e.replyTables,digest);
  const handlers=new Map(plan.handlers.map(h=>[key({state:h.from,event:h.event}),h]));
  const groups=Map.groupBy(rows,group);
  const afterReplay=new Map();
  for (const table of visible) {
    const expected=groups.get(group(table));
    requireThat(!afterReplay.has(group(table)) && expected?.length===table.entries.length &&
      expected.every(r=>r.handling==="on" &&
        table.entries.some(x=>x.event===r.event && x.line===r.line)),"Unlisted fresh reply table");
    afterReplay.set(group(table),table);
  }
  const byInput=new Map(inputs.map(input=>[key(input),input]));
  const question=r=>JSON.stringify([r.state,r.event,path(r.field)]);
  const questions=new Map(rows.map(row=>[question(row),row]));
  const detailed=new Map();
  function register(method,proofs) {
    for (const proof of proofs) {
      const k=question(proof), input=questions.get(k);
      requireThat(input?.handling==="on" && input.line===proof.line &&
        input.field.type===proof.field.type && !detailed.has(k),"Unlisted or repeated "+method+" answer");
      detailed.set(k,{method});
    }
  }
  // Two correct equations from different Writer builds do not describe
  // the two commits of the same service.
  const remote=checkedTaskReads(e.replyTaskReads,digest);
  const local=checkedLocalReads(e.replyLocalReads,digest);
  const writers=new Set();
  if (remote.length) writers.add(e.replyTaskReads.writer);
  if (local.length) writers.add(e.replyLocalReads.writer.digest);
  for (const row of e.replyTables?.rows??[]) if (row.claim?.callerCommit && tables.includes(row.claim))
    for (const sample of row.samples) writers.add(sample.caller?.writer);
  if (writers.size>1 || writers.has(undefined)) throw new RequestMismatch("Different Writer builds in reply evidence");
  register("task",remote);
  register("helper",checkedHelpers(e.replyHelpers,digest));
  register("local",local);
  register("variant",checkedVariants(e.replyVariants,digest));
  const byGroup=Map.groupBy(tables,group);
  const byHandler=new Map(assignments.map(a=>[key(a),a]));
  const dispatch=new Map();
  for (const [k,proofs] of byGroup) {
    const table=proofs[0], expected=groups.get(k);
    requireThat(proofs.length===1 && expected?.length===table.entries.length &&
      expected.every(r=>r.handling==="on" &&
        table.entries.some(x=>x.event===r.event && x.line===r.line)),"Unlisted reply table");
    for (const entry of table.entries) {
      const id=key({state:table.state,event:entry.event});
      if (!dispatch.has(id)) dispatch.set(id,[]);
      dispatch.get(id).push(table);
    }
  }
  for (const [k,a] of byHandler) {
    const input=byInput.get(k);
    requireThat(input?.handling==="on" && input.line===a.line && input.mode!=="local","Unlisted reply assignment");
  }
  const totals={fields:fields.length,inputs:inputs.length,groups:groups.size,complete:0,rows:rows.length,
    table:0,assignment:0,constant:0,partition:0,variant:0,fresh:0,task:0,helper:0,local:0,open:0};
  const folded=new Map(), reads=checkedAnswers(e.readSafety,digest);
  const id=(row,view)=>JSON.stringify([row.state,row.event,view]);
  const commitments=new Map(), used=new Map();
  if (reads.length) for (const row of checkedRemoteRules(e.remoteRules,digest)) {
    if (row.commit?.fold) {
      for (const a of foldAnswers(p,row,reads)) folded.set(id(row,a.view),{from:row.state,event:row.event,...a});
    } else {
      const h=handlers.get(key(row));
      for (const a of committedAnswers(plan,p,h,row,reads)) commitments.set(id(row,a.view),a);
    }
  }
  const answers=[];
  for (const cells of groups.values()) {
    let complete=true;
    for (const r of cells) {
      const k=key(r);
      const a=detailed.get(question(r)) ?? answer(plan,p,r,handlers.get(k),dispatch.get(k)??[],byHandler.get(k));
      if (a.method==="open" && afterReplay.has(group(r))) {
        a.method="fresh";
        delete a.reason;
      }
      const q=id(r,r.field.view), composed=folded.get(q)??commitments.get(q);
      // A whole read covers the tag and payload of a named variant,
      // even though the scalar table check cannot project that value.
      if (a.method==="open" && composed && r.handling==="on" && r.mode!=="local" &&
          (!r.field.unsupported || r.field.unsupported==="named variant")) {
        if (commitments.has(q)) used.set(q,composed);
        a.method="composed";
        totals.composed??=0;
        delete a.reason;
      }
      totals[a.method]++;
      if (a.method==="open") complete=false;
      answers.push({state:r.state,event:r.event,field:path(r.field),...a});
    }
    if (complete) totals.complete++;
  }
  // A missing path can explain a missing witness. It never supplies a
  // public answer, and ignoring an input is still a separate decision.
  if (totals.open && !plan.gaps.length && !p.machine.local && !p.machine.keyedReplies?.size) {
    const reached=freshReplyStates(plan,p);
    for (const a of answers) if (a.method==="open" && !reached.has(a.state)) {
      a.status??="disconnected";
      a.reason=(a.status==="ignored"?"ignored reply, ":"")+"no path from init on fresh instances";
    }
  }
  const result={status:"counted",digest,totals,answers,inventoryNotes:gaps,...(writers.size && {writer:[...writers][0]}),
    ...used.size && {commits:{remote:e.remoteRules.evidence,reads:e.readSafety.evidence,values:[...used.values()]}},
    ...folded.size && {folds:{remote:e.remoteRules.evidence,reads:e.readSafety.evidence,values:[...folded.values()]}},
    scope:"Public fields after matching replies that commit, on successful reads. Composition uses the complete read of a fresh commit. Fresh rows and path checks start at this build's init, allow deferred replay and exclude imported, restored, replaced or migrated state. Includes unreachable handlers. Local delivery counts separately from a remote commit.",
    limits:"Counts fields once each. Tables, assignments, variants, calculations and task reads include SQLite examples. Constant and partition answers use source literals, without a separate replay of this field. A source path alone cannot establish reachability. No claim about business intent or adapter behavior."};
  return {...result,evidence:stamp(result)};
}

export async function replyCoverage(compiler,file,digest,e) {
  if (!digest) return;
  try {
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.replySchema.views.length || !plan.replySchema.operations.length) return;
    const p=await enforcedProgram(compiler,file);
    const result=countReplies(plan,p,e);
    if (result.totals.inputs) return result;
  } catch (error) {
    return {status:error instanceof RequestMismatch || error instanceof CoverageError ? "disagreement":"unverified",
      digest,error:error.message.slice(0,200)};
  }
}

// When rendering a full report, tie composed answers back to the two
// contributing proofs. Reject a stale sibling even when the summary
// itself survived a round trip through JSON.
export function checkedCoverage(report,digest,e) {
  if (!digest || report?.digest!==digest || report.status!=="counted" || report.evidence!==stamp(report)) return;
  if (e && report.totals.composed) {
    if (!checkedAnswers(e.readSafety,digest).length || !checkedRemoteRules(e.remoteRules,digest).length) return;
    for (const part of [report.commits,report.folds]) if (part &&
      (part.remote!==e.remoteRules.evidence || part.reads!==e.readSafety.evidence)) return;
  }
  return report;
}

export function coverageLines(report,digest,e) {
  if (!digest || report?.digest!==digest) return [];
  if (report.status!=="counted") return ["Reply coverage unavailable · "+report.error];
  if (!checkedCoverage(report,digest,e)) return [];
  const {table,assignment,constant,partition,variant,fresh,task,helper,local,open,rows}=report.totals;
  if (!rows) return [];
  const lines=["Public fields after reply commits · "+rows+" questions. "+table+" by table, "+
    assignment+" by assignment, "+(variant?variant+" by whole variant, ":"")+
    (fresh?fresh+" on fresh instances after deferred replay, ":"")+
    (task?task+" at the task before local delivery, ":"")+
    (report.totals.composed?report.totals.composed+" by composing a decision and read, ":"")+
    (helper?helper+" by calculation, ":"")+
    (local?local+" on local delivery, ":"")+(constant+partition)+" by source literals, "+open+" open."];
  if (report.commits) {
    lines.push("Fresh commits · saved in each display formula is the final payload after any caller replay.");
    for (const a of report.commits.values)
      for (const line of committedLines(a)) lines.push(a.from+" + "+a.event+" · "+line);
  }
  for (const a of report.folds?.values??[]) lines.push(a.from+" + "+a.event+" · "+foldAnswerLine(a));
  for (const group of Map.groupBy(report.answers.filter(r=>r.method==="open"),
    r=>JSON.stringify([r.state,r.event])).values()) {
    const [r]=group;
    lines.push("Open · "+r.state+" + "+r.event+" · "+group.map(a=>a.field).join(", ")+
      (r.status?" · "+r.reason:"")+".");
  }
  return lines;
}
