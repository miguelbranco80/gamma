// A single abandoned write is recovered before the same pump claims
// surviving work. Observe both sides of that claim. The FIFO theorem is
// about the earlier SQLite commit, never the subsequent adapter calls.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {outbox,snapshot} from "./replay-commands.mjs";

const crash=e=>e.inputs.at(-1).event.kind.endsWith("::UncertainCrash");
const handoff=({attemptId,kind,claimGen,atMs,boot})=>({attemptId,kind,claimGen,atMs,boot});
const dispatch=q=>q.status==="Pending"?{...q,status:"Dispatched",claimGen:1}:q;

// Keep the exact payload, status and claim generation, even for an
// attempt cancelled by a buffered caller before the worker could run.
export function checkRecovery(e,{outbox:rows,recovery}) {
  if (!crash(e)) return check(!recovery,"Unexpected FIFO restart");
  const {source,schedule}=e, atMs=e.inputs.at(-1).atMs;
  const surviving=rows.filter(q=>q.status==="Pending");
  check(e.reboots.length===1 && !e.abandoned && same(recovery?.reboots,e.reboots) &&
    same(recovery.after,rows.map(dispatch)) &&
    same(recovery.calls,[handoff({...source,boot:1,atMs:schedule.handoffAtMs}),
      ...surviving.map(q=>handoff({...dispatch(q),boot:2,atMs}))]) &&
    rows.filter(q=>q.attemptId>=schedule.nextAttemptId).every(q=>q.claimGen===0 &&
      ["Pending","Cancelled"].includes(q.status)),"Different FIFO commit, restart or handoff");
}

function durable(run) {
  const [envelopes,,...other]=snapshot(run);
  return [envelopes,...other];
}

export async function callerTransaction(p,path,options,e,count) {
  if (!crash(e)) return eventTransaction(p,path,0,options);
  const dir=mkdtempSync(join(tmpdir(),"gamma-remote-fifo-"));
  try {
    let committed,prior;
    const recovery={file:join(dir,"run.db"),start:path.length-count-1,inspect(run) {
      check(!committed && !run.store.db.isTransaction &&
        !run.store.db.prepare("SELECT 1 FROM outbox WHERE instance_id<>'sample' LIMIT 1").get(),
        "Repeated, uncommitted or misrouted recovery handoff");
      committed=outbox(run);
      prior=durable(run);
    },after(run) {
      check(committed && same(prior,durable(run)),"Recovery handoff changed durable state");
    }};
    const run=await eventTransaction(p,path,0,{...options,recovery});
    const {reboots,calls,requests:after,batch}=run;
    const handoffs=calls.filter(c=>c.boot===2 || c.attemptId===e.source.attemptId).map(handoff);
    const attempts=committed.map(({attemptId,status})=>({attemptId,status}));
    return {...run,batch:{...batch,attempts},requests:committed,recovery:{reboots,calls:handoffs,after}};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}
