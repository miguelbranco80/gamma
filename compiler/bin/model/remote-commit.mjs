// Count only work created inside this dispatch. A handoff, a timeout
// sweep and an adapter response all occur outside the commit boundary.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {hash,requireThat} from "./load.mjs";
import {commitGraph,commitProof,exits,issued} from "./remote-commit-proof.mjs";
import {compareCallers,replayCallers} from "./remote-fifo-run.mjs";
import {foldPlan,foldProof} from "./remote-fold-proof.mjs";
import {checkFold,foldSuffix} from "./remote-fold-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

// Check the induction result against the actual ordered decisions and
// persisted rows. Payloads and request timing are checked by replayCallers.
function checkTrial(c,g,e,{batch,state,outbox,timers,terminal}) {
  const {order,before,inbox,alarms}=batch, [reply,...later]=order;
  const first=later.findIndex(d=>d.entered)+1;
  const entry=first && exits(g).find(r=>r.to===order[first].next.tag && r.caller===order[first].input.kind);
  const end=entry || c, visits=!g.scan?0:end.terminal?first:before.length;
  const passive=kind=>g.passive?.find(x=>x.caller===kind)?.action;
  const kept=!g.scan?before:entry?before.slice(first).filter(x=>entry.retain.includes(x.kind)):
    before.filter(x=>passive(x.kind)==="defer");
  check((!first || entry) && state.tag===end.to && terminal===end.terminal &&
    later.length===visits && same(inbox,kept) && later.every((d,i)=>{
      if (i+1===first) return !d.deferred && !d.ignored;
      if (d.entered || d.queued.length) return false;
      const action=passive(d.input.kind);
      if (action) return d.deferred===(action==="defer") && !!d.ignored===(action==="ignore") &&
        same(d.next,order[i].next);
      if (!first || i<first) return !d.deferred && !d.ignored && d.next.tag===c.to &&
        g.routes.some(r=>!r.entered && r.caller===d.input.kind);
      const again=entry.retain.includes(d.input.kind);
      return d.deferred===again && !!d.ignored===!again && same(d.next,order[first].next);
    }),"Different FIFO entry, final state or retained callers");
  const start=e.schedule.nextAttemptId;
  const newRows=outbox.filter(q=>q.attemptId>=start);
  const sites=[...issued(c),...entry?entry.requests:[]];
  check(reply.queued.length===issued(c).length && (!entry || order[first].queued.length===entry.requests.length) &&
    sites.length===newRows.length && same(order.flatMap(d=>d.queued),newRows.map(q=>q.attemptId)) &&
    newRows.every((q,i)=>q.kind===sites[i].operation && q.readonly===(sites[i].kind==="read") &&
      q.attemptId===start+i && q.claimGen===0 &&
      q.status===(entry && i<issued(c).length?"Cancelled":"Pending")),
    "Different request issuer or survival after caller replay");
  const alarm=(s,status)=>s.arm?[{name:s.arm.event,due:reply.atMs+s.arm.delayMs,status}]:[];
  const added=[...alarm(c,entry?"Cancelled":"Active"),...entry?alarm(entry,"Active"):[]];
  const active=added.flatMap(({status,...a})=>status==="Active"?[a]:[]);
  check(same(timers,c.entered?active:e.schedule.beforeTimers) &&
    same(added,alarms.slice(alarms.length-added.length).map(({name,due,status})=>({name,due,status}))),
    "Different new alarm status after caller replay");
}

// A pair can exhibit the first entry without showing the remaining
// suffix. Repeat that pair to exercise the sink. For a repeated entry
// try numeric boundaries too. No inbox bound enters either proof.
const sinks=row=>row.buffered.filter(t=>!t.terminal && t.batch.order.slice(1).some(d=>d.entered));
async function longer(p,fresh,row,t,explored,bounds,fold) {
  const {example}=t, e=row.examples[example], finish=e.inputs.at(-1);
  const more=fold?foldSuffix(p,e,t,fold):
    t.inputs.slice(-3,-1).map(({event,atMs},i)=>({event:{...event,eventId:"early-"+(2+i)},atMs}));
  const path=[], inputs=[...t.inputs.slice(0,-1),...more,finish];
  requireThat(inputs.length<=bounds.steps && explored.decisions+inputs.length<=bounds.decisions &&
    explored.stores<bounds.stores,"Longer FIFO example exceeds budget");
  for (const input of inputs) {
    explored.decisions++;
    const step=decideEarly(p,path.at(-1)?.frame,input);
    requireThat(step,"No longer FIFO history");
    path.push(step);
  }
  explored.stores++;
  try { return await replayCallers(fresh,row.claim,e,example,path,2+more.length); }
  catch (err) {
    if (fault(err) || err instanceof ContractError || err instanceof SyntaxError)
      throw new RequestMismatch("SQLite rejected a longer FIFO history · "+err.message);
    throw err;
  }
}

export async function finalCommit(plan,p,fresh,h,row,explored,bounds,out,number) {
  if (!row.claim.fifo?.decision) return;
  try {
    const repeated=foldPlan(plan,p,h,row.claim,bounds);
    const graph=repeated?.graph??commitGraph(plan,p,h,row.claim);
    const fold=repeated?.fold;
    const {script,expected}=fold?foldProof(plan.digest,row.claim,graph,fold):commitProof(plan.digest,row.claim,graph);
    requireThat(solve(script,bounds)===expected.join("\n"),"FIFO induction did not hold");
    const proof={digest:hash(script),expected}, extended=[];
    for (const t of fold?row.buffered:sinks(row)) extended.push(await longer(p,fresh,row,t,explored,bounds,fold));
    const commit={status:"proved",graph,proof,extended,...fold && {fold}};
    checkCommit({...row,commit},plan.digest);
    if (out) {
      proof.file="remote-commit-"+number+".smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return commit;
  } catch (err) {
    if (err instanceof RequestMismatch) throw err;
    return {status:"open",reason:err.message.slice(0,170)};
  }
}

export function checkCommit(row,digest) {
  const {commit,claim,examples,buffered}=row;
  if (!commit || commit.status==="open") return;
  if (commit.fold || commit.graph?.some(g=>g.fold)) return checkFold(row,digest);
  const {proof,graph,extended}=commit, required=sinks(row);
  check(claim.fifo?.decision && commit.status==="proved" && graph.length===claim.cells.length &&
    extended.length===required.length,"Incomplete FIFO induction evidence");
  const {script,expected}=commitProof(digest,claim,graph);
  check(proof.digest===hash(script) && same(expected,proof.expected),"Different FIFO graph or proof obligations");
  for (const [i,t] of extended.entries()) {
    const prior=required[i];
    compareCallers(claim,examples[t.example],t,4);
    check(t.example===prior.example && same(t.batch.before,[...prior.batch.before,...prior.batch.before]) &&
      same(t.state,prior.state) && (t.batch.order.at(-1).ignored || t.batch.order.at(-1).deferred),
      "Different extended FIFO example");
  }
  for (const t of [...buffered,...extended]) {
    const e=examples[t.example], i=e.target.i;
    checkTrial(claim.cells[i],graph[i],e,t);
  }
}
