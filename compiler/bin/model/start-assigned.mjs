// A linked Writer has no public create. Get its arguments from a real
// flush, then reconstruct the callers and compare the committed database
// after closing it. Never seed the batch, queue, caller state or replies.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {writerCallers} from "./guard-writer.mjs";
import {option,requireThat,same} from "./load.mjs";
import {replay} from "./recurrence-store.mjs";
import {queuedWriter} from "./writer-exchanges.mjs";

const ticket=(p,path,i)=>p.key ? path[0].input.init[p.key] : "caller-"+(i+1);

function reopen(dbPath,p,paths,step) {
  const {writer,local:{operation}}=p, {input,frame,observation}=step;
  const id=JSON.stringify(["writer",operation,1]);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    const rows=db.prepare("SELECT * FROM local_calls ORDER BY seq").all();
    const ownerOf=id=>db.prepare("SELECT machine_name FROM machine_owners WHERE instance_id=?").get(id)?.machine_name;
    checkEarly(ownerOf(id)===writer.machine.name,"Changed Writer owner after reopening");
    checkEarly(rows.length===paths.length,"Changed assigned caller count");
    const assigned=paths.map((path,i)=>{
      const {state,waiting:w}=path.at(-1).frame;
      const row=rows[i], owner=ticket(p,path,i);
      checkEarly(row.caller===owner && row.operation===operation && row.seq===i+1 &&
        row.batch===id && row.answer_json===null && row.attempt_id===w.attemptId &&
        row.wait_tag===state.tag && same(JSON.parse(row.subject_json),w.subject),
        "Changed ordered caller or subject after reopening");
      const saved=db.prepare("SELECT * FROM envelopes WHERE id=?").get(owner);
      checkEarly(ownerOf(owner)===p.machine.name && saved?.ver===path.length && !saved.is_terminal &&
        same(JSON.parse(saved.state_json),state) && same(JSON.parse(saved.context_json),path.at(-1).frame.context),
        "Changed waiting caller after reopening");
      return {owner,attemptId:w.attemptId,subject:w.subject};
    });
    checkEarly(same(input.init,{batch:id,head:assigned[0].subject,tail:option(assigned[1]?.subject)}),
      "The assigned prefix differs from the Writer arguments");
    const envelope=db.prepare("SELECT * FROM envelopes WHERE id=?").get(id);
    checkEarly(envelope?.ver===1 && envelope.schema_ver===writer.machine.version && envelope.is_terminal===0 &&
      envelope.last_decision_ms===input.atMs && envelope.next_attempt_id===frame.next &&
      same(JSON.parse(envelope.context_json),frame.context) && same(JSON.parse(envelope.state_json),frame.state),
      "Changed Writer state or context after reopening");
    const state=JSON.parse(envelope.state_json);
    const views=Object.fromEntries(Object.entries(writer.views).map(([name,f])=>[name,f(state)]));
    const timers=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE instance_id=? AND status='Active'")
      .all(id).map(t=>({...t}));
    checkEarly(same(views,observation.views) && same(timers,frame.timers) &&
      !db.prepare("SELECT 1 FROM deferred_inbox WHERE instance_id=?").get(id),"Changed Writer observation");
    const commands=db.prepare("SELECT * FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id);
    checkEarly(commands.length===1 && commands[0].boot_id===null && commands[0].lease_until_ms===null &&
      [0,1].includes(commands[0].readonly),"Changed Writer claim after reopening");
    const requests=commands.map(r=>({attemptId:r.attempt_id,kind:r.kind,payload:JSON.parse(r.payload_json),readonly:!!r.readonly,
        timeoutMs:r.timeout_ms,safeUntilMs:r.safe_until_ms,status:r.status,claimGen:r.claim_gen}));
    checkEarly(same(requests,frame.pending.map(c=>({...c,safeUntilMs:c.safeUntilMs??null,status:"Pending",claimGen:0}))),
      "Changed initial Writer request after reopening");
    return {state,views,timers,requests,emits:[],assigned};
  } finally { db.close(); }
}

export async function assignedStarts(compiler,file,digest,peer,report,claim,gaps,validate) {
  requireThat(claim.direct && claim.cells.length===1 && !claim.boundary?.emits &&
    !claim.cells[0].terminal && claim.cells[0].requests.length===1,"Unsupported Writer start");
  const {p,waiting:[a,b],limits,stats}=await writerCallers(compiler,file,digest,gaps,performance.now()+5000,peer);
  requireThat(a && b && !same(a.at(-1).frame.waiting.subject,b.at(-1).frame.waiting.subject),
    "Need two distinguishable callers for a Writer start");
  claim.assignment={operation:p.local.operation,caller:p.local.task.compiled,name:p.machine.name,
    version:p.machine.version,...p.key && {key:p.key}};
  report.limits={...report.limits,caller:limits};
  report.explored.caller=stats;
  report.scope+=" The queue selects the arguments. Caller responses are scripted. Only the three shown queue prefixes were replayed.";
  const examples=[];
  for (const paths of [[a],[a,b],[b,a]]) {
    const [one,two]=paths, first=ticket(p,one,0);
    report.explored.assignments++;
    const {queue,input}=await replay(p,one,undefined,two,first);
    report.explored.decisions++;
    const step=decideEarly(queuedWriter(p.writer,queue),undefined,input);
    requireThat(step && !step.frame.deferred.length && !step.observation.emits.length &&
      step.frame.pending.length===1 && !step.frame.waiting,"Writer start rejected or outside replay");
    const dir=mkdtempSync(join(tmpdir(),"gamma-assigned-start-")), dbPath=join(dir,"work.db");
    try {
      const {trace,id,now}=await replay(p,one,{path:[step],checkpoint:{dbPath,clock:true}},two,first);
      checkEarly(id===input.init.batch && now===input.atMs && trace.at(-1).event==="Init" &&
        trace.at(-1).instance===id && same(trace.at(-1).args,input.init),"Different assigned Writer start");
      const {assigned,...actual}=reopen(dbPath,p,paths,step);
      const example=validate(step,claim,actual);
      examples.push({...example,assignment:{assigned,trace}});
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  return examples;
}
