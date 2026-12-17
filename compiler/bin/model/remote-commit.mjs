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
import {prefixPlan} from "./remote-prefix-plan.mjs";
import {prefixProof} from "./remote-prefix-proof.mjs";
import {checkPrefix,replacementTrial} from "./remote-prefix-run.mjs";
import {checkClock} from "./remote-same-clock.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

// Check the induction result against the actual ordered decisions and
// persisted rows. Payloads and request timing are checked by replayCallers.
function checkTrial(c,g,e,{batch,state,outbox,timers,terminal},update) {
  const {order,before,inbox,alarms}=batch, [reply,...later]=order;
  const first=later.findIndex(d=>d.entered && d.next.tag!==c.to)+1;
  const renewals=later.filter(d=>d.entered && d.next.tag===c.to);
  const entry=first && exits(g).find(r=>r.to===order[first].next.tag && r.caller===order[first].input.kind);
  const end=entry || c, visits=!g.scan?0:end.terminal?first:before.length;
  const passive=kind=>g.passive?.find(x=>x.caller===kind)?.action;
  const kept=!g.scan?before:entry?before.slice(first).filter(x=>entry.retain.includes(x.kind)):
    before.filter(x=>passive(x.kind)==="defer");
  check((!first || entry) && state.tag===end.to && terminal===end.terminal &&
    later.length===visits && same(inbox,kept) && later.every((d,i)=>{
      if (i+1===first) return !d.deferred && !d.ignored;
      if (d.entered && d.next.tag===c.to) return (!first || i<first) && !d.deferred && !d.ignored &&
        !d.queued.length && (update || same(d.next,reply.next)) && g.routes.some(r=>r.renewal && r.caller===d.input.kind);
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
  const added=[...renewals.flatMap(()=>alarm(c,"Cancelled")),
    ...alarm(c,entry?"Cancelled":"Active"),...entry?alarm(entry,"Active"):[]];
  const active=added.flatMap(({status,...a})=>status==="Active"?[a]:[]);
  check(same(timers,c.entered?active:e.schedule.beforeTimers) &&
    same(added,alarms.slice(alarms.length-added.length).map(({name,due,status})=>({name,due,status}))),
    "Different new alarm status after caller replay");
}

// A pair can exhibit the first entry without showing the remaining
// suffix. Repeat that pair to exercise the sink. For a repeated entry
// try numeric boundaries too. No inbox bound enters either proof.
const sinks=row=>row.buffered.filter(t=>!t.terminal &&
  t.batch.order.slice(1).some(d=>d.entered && d.next.tag!==t.batch.order[0].next.tag));
async function longer(p,fresh,row,t,explored,bounds,fold) {
  const {example}=t, e=row.examples[example];
  const more=fold?foldSuffix(p,e,t,fold):
    t.inputs.slice(-3,-1).map(({event,atMs},i)=>({event:{...event,eventId:"early-"+(2+i)},atMs}));
  return trial(p,fresh,row,{example,callers:[...t.inputs.slice(-3,-1),...more]},explored,bounds);
}

async function trial(p,fresh,row,{example,callers},explored,bounds) {
  const e=row.examples[example];
  const path=[], inputs=[...e.inputs.slice(0,-1),...callers,e.inputs.at(-1)];
  requireThat(inputs.length<=bounds.steps && explored.decisions+inputs.length<=bounds.decisions &&
    explored.stores<bounds.stores,"Longer FIFO example exceeds budget");
  for (const input of inputs) {
    explored.decisions++;
    const step=decideEarly(p,path.at(-1)?.frame,input);
    requireThat(step,"No longer FIFO history");
    path.push(step);
  }
  explored.stores++;
  try { return await replayCallers(fresh,row.claim,e,example,path,callers.length); }
  catch (err) {
    if (fault(err) || err instanceof ContractError || err instanceof SyntaxError)
      throw new RequestMismatch("SQLite rejected a longer FIFO history · "+err.message);
    throw err;
  }
}

function obligations(digest,claim,{graph,fold,prefix}) {
  if (fold) return foldProof(digest,claim,graph,fold);
  const main=commitProof(digest,claim,graph);
  if (prefix) {
    const values=prefixProof(digest,claim,graph,prefix);
    main.script+="(reset)\n"+values.script;
    main.expected.push(...values.expected);
  }
  return main;
}

export async function finalCommit(plan,p,fresh,h,row,explored,bounds,out,number) {
  if (!row.claim.fifo?.decision) return;
  try {
    const repeated=foldPlan(plan,p,h,row.claim,bounds);
    const graph=repeated?.graph??commitGraph(plan,p,h,row.claim,{renewals:!!row.fifoExclusions?.clock});
    const fold=repeated?.fold;
    const commit={status:"proved",graph,extended:[],...fold && {fold}};
    function prove(scope) {
      const result=obligations(plan.digest,row.claim,scope);
      requireThat(solve(result.script,bounds)===result.expected.join("\n"),"FIFO induction did not hold");
      return result;
    }
    let proof=prove(commit);
    for (const t of fold?row.buffered:sinks(row))
      commit.extended.push(await longer(p,fresh,row,t,explored,bounds,fold));
    // A missing payload proof leaves the position and survival proof intact.
    // A contradiction with the running program invalidates the whole result.
    if (!fold) try {
      const prefix=prefixPlan(plan,p,h,row.claim,graph);
      if (prefix) {
        const combined=prove({graph,prefix}), test=replacementTrial(row,prefix);
        if (test) commit.replacement=await trial(p,fresh,row,test,explored,bounds);
        commit.prefix=prefix;
        proof=combined;
      }
    } catch (err) {
      if (err instanceof RequestMismatch) throw err;
      commit.valueLimit=err.message.slice(0,170);
    }
    const {script,expected}=proof;
    commit.proof={digest:hash(script),expected};
    checkCommit({...row,commit},plan.digest);
    if (out) {
      commit.proof.file="remote-commit-"+number+".smt2";
      writeFileSync(join(out,commit.proof.file),script,{flag:"wx"});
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
  const {script,expected}=obligations(digest,claim,commit);
  check(proof.digest===hash(script) && same(expected,proof.expected),"Different FIFO graph or proof obligations");
  for (const [i,t] of extended.entries()) {
    const prior=required[i];
    compareCallers(claim,examples[t.example],t,4);
    check(t.example===prior.example && same(t.batch.before,[...prior.batch.before,...prior.batch.before]) &&
      same(t.state,prior.state) && (t.batch.order.at(-1).ignored || t.batch.order.at(-1).deferred),
      "Different extended FIFO example");
  }
  const extra=commit.prefix && replacementTrial(row,commit.prefix);
  const added=commit.replacement;
  check(!!extra===!!added,"Missing or unexpected replacement history");
  if (extra) {
    compareCallers(claim,examples[extra.example],added,4);
    check(added.example===extra.example && same(added.inputs.slice(-5,-1),extra.callers) &&
      added.batch.order[3].entered,"Different replacement history");
  }
  if (commit.prefix) checkPrefix(row);
  // A renewal can rewrite fields only under the linked caller proof.
  // Check *every* resulting assignment against the live payload first.
  const updates=row.fifoExclusions?.clock?.steps.filter(s=>s.update)??[];
  if (updates.length) checkClock(row);
  for (const t of [...buffered,...extended,...added?[added]:[]]) {
    const e=examples[t.example], i=e.target.i;
    checkTrial(claim.cells[i],graph[i],e,t,updates.some(s=>s.i===i));
  }
}
