// Confirm the rows with ordinary generated bindings and real SQLite
// commits. The search never decides whether a source route is possible.
import { ContractError, sameValue as same } from "../../../runtime/src/index.ts";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { certifyReads } from "./caller-read-rules.mjs";
import { callerTable } from "./caller-actions.mjs";
import { candidates } from "./compare-probe.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { actions, starts } from "./decision-model.mjs";
import { checkEarly, decideEarly, replayEarly } from "./early-input-run.mjs";
import { checkedRules } from "./event-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, wireKey } from "./load.mjs";
import { checkedTables } from "./reply-table-run.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";

const bounds={arguments:3,payloads:4,replay:0,elapsedMs:86400000,steps:9,decisions:384,stores:24,probes:4};
const stamp=({digest,claim,samples})=>hash(JSON.stringify([digest,claim,samples]));

function* seeds(p,frame,gaps,index) {
  if (!frame) return yield* starts([p],bounds);
  // Include ignored events. They are deliberately absent from actions().
  for (const event of p.machine.inputs.events) {
    const step={event,fields:{now:frame.now}};
    for (const input of inputsFor(p,step,frame,gaps))
      yield {...input,event:{...input.event,eventId:"action-"+index}};
  }
  for (const input of actions([p],[frame],bounds,gaps)) {
    const e=input.event;
    if (e.timerId || (e.attemptId && !/::(Expired|UncertainCrash)$/.test(e.kind) &&
        (!e.kind.endsWith("::TimedOut") || input.atMs>frame.now))) yield input;
  }
}

function checkSample(claim,row,path,history) {
  const {commits,requests}=history, last=commits.at(-1), prior=commits.at(-2);
  const input=last.input.event, step=last.decisions[0];
  checkEarly(prior.state.tag===row.state && input.kind===row.event && last.decisions.length===1 &&
    !step.deferred && step.ignored===(row.kind==="ignore") && !last.emits.length,
    "Caller action differs from the decision inventory");
  const writes=requests.filter(c=>!c.readonly);
  if (claim.noPriorWrites.includes(row.state)) checkEarly(writes.every(c=>step.queued.includes(c.attemptId)),
    "A write predates the caller action");
  if (row.kind==="ignore") {
    checkEarly(!step.queued.length && same(path.at(-2).frame,path.at(-1).frame),
      "An ignored caller input changed the machine");
  } else if (row.kind==="stop") {
    checkEarly(last.state.tag===row.to && !step.queued.length && !last.timers.length &&
      !last.inbox.length && last.attempts.every(a=>["Cancelled","Settled"].includes(a.status)),
      "A terminal caller action left live work");
    for (const d of claim.displays.filter(v=>v.state===row.to)) {
      const shown=d.to.reduce((o,k)=>o?.[wireKey(k)],last.views[d.view]);
      checkEarly(shown===d.value,"Terminal view differs from the caller table");
    }
  } else if (row.kind==="queue" || row.kind==="read") {
    const read=row.kind==="read";
    checkEarly(last.state.tag===row.to && step.queued.length===1 &&
      requests.some(c=>c.attemptId===step.queued[0] && c.kind===row.operation && c.status==="Pending" &&
        c.readonly===read),"Caller did not queue the expected "+(read?"read":"write"));
  }
  return {inputs:commits.map(c=>c.input),result:last.state,views:last.views,
    ...history.reboots && {reboots:history.reboots},
    attempts:last.attempts,timers:last.timers,writes:writes.map(c=>c.kind)};
}

// One prefix per live tag and list of pending operations. Two replies
// can pass through the same state before a caller acts. Only complete tables
// with every active cell exercised get the compact presentation.
async function sample(p,fresh,report,gaps,rules,tables) {
  const {claim,explored,samples}=report;
  const seen=new Set(), pending=[[]];
  const goal=claim.rows.filter(r=>r.kind!=="handler").length;
  // The ordinary breadth-first search can miss a state gated by a rare
  // service response. Try reaching that state with the inputs of a
  // checked rule. They supply no premise for the caller inventory and
  // must pass validation and the full SQLite replay again.
  function* suggestions() {
    const checked=checkedRules(rules,report.digest,{direct:true});
    for (const row of checked) {
      const hint=row.examples[0];
      if (!row.claim.boundary && !row.claim.timer && hint)
        yield {state:row.state,inputs:hint.inputs.slice(0,-1),prior:hint.prior};
    }
    // A conditional write can be the only way to reach a state that
    // ignores every caller. In that case no rule starts in that state.
    // Keep the last input too and reconstruct the entire prefix.
    for (const row of checked) {
      if (row.claim.boundary) continue;
      for (const s of row.examples)
        if (claim.live.includes(s.state?.tag) && s.inputs?.[0]?.atMs===0)
          yield {state:s.state.tag,inputs:s.inputs,prior:s.state};
    }
    const accepted=new Set(checkedTables(tables,report.digest));
    for (const row of tables?.rows??[]) if (accepted.has(row.claim)) {
      for (const {reboots,trace,state} of row.samples) {
        if (!claim.live.includes(state) || trace[0].atMs!==0 ||
            reboots.length && (reboots.length!==1 || !trace.at(-1).event?.kind.endsWith("::UncertainCrash"))) continue;
        // Restore a fresh event ID for each caller in this new run. The
        // reply still has to match a live SQLite claim from this prefix.
        const inputs=trace.map(({atMs,init,event},i)=>init ? {atMs,init} :
          {atMs,event:claim.callers.includes(event.kind)?{...event,eventId:"action-"+i}:event});
        yield {state,inputs};
      }
    }
  }
  function* paths() {
    yield* pending;
    const reached=new Set(pending.map(a=>a.at(-1)?.frame.state.tag));
    for (const {state,inputs,prior} of suggestions()) {
      if (samples.length===goal || explored.decisions>=bounds.decisions) return;
      if (reached.has(state) || inputs.length>=bounds.steps) continue;
      const path=[];
      for (const input of inputs) {
        if (explored.decisions>=bounds.decisions || !valid(p,input)) break;
        explored.decisions++;
        let next;
        try { next=decideEarly(p,path.at(-1)?.frame,input); }
        catch (e) {
          if (!(e instanceof ContractError) && !fault(e)) throw e;
          gaps.add(e.name);
          break;
        }
        if (!next || next.observation.done) break;
        path.push(next);
      }
      const last=path.at(-1)?.frame.state;
      if (path.length===inputs.length && last?.tag===state && (!prior || same(last,prior))) {
        reached.add(state);
        yield path;
      }
    }
  }
  for (const path of paths()) {
    if (path.length>=bounds.steps) { gaps.add("steps"); continue; }
    const frame=path.at(-1)?.frame, state=frame?.state.tag;
    for (const {input,execute} of candidates([p],seeds(p,frame,gaps,path.length),bounds.probes)) {
      if (samples.length===goal) return;
      if (explored.decisions>=bounds.decisions || explored.stores>=bounds.stores) {gaps.add("budget");return;}
      if (!valid(p,input)) continue;
      explored.decisions++;
      let next;
      try { next=execute(()=>decideEarly(p,frame,input)); }
      catch (e) {
        if (!(e instanceof ContractError) && !fault(e)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!next) continue;
      const more=[...path,next], key=JSON.stringify([next.frame.state.tag,next.frame.pending.map(c=>c.kind)]);
      if (!next.observation.done && !seen.has(key)) {seen.add(key);pending.push(more);}
      const cell=claim.rows.findIndex(r=>r.state===state && r.event===input.event?.kind);
      if (cell<0 || claim.rows[cell].kind==="handler" || samples.some(s=>s.cell===cell)) continue;
      explored.stores++;
      const reboot=more.some(x=>x.input.event?.kind.endsWith("::UncertainCrash"));
      const dir=reboot && mkdtempSync(join(tmpdir(),"gamma-caller-"));
      try {
        const history=await replayEarly(fresh,more,undefined,dir ? {restartFile:join(dir,"run.db")} : {});
        samples.push({cell,...checkSample(claim,claim.rows[cell],more,history)});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,120));
      } finally { if (dir) rmSync(dir,{recursive:true,force:true}); }
    }
  }
}

export async function callerActions(compiler,file,digest,projection,rules,out,tables) {
  const report={status:"unverified",digest,bounds,explored:{decisions:0,stores:0},samples:[],
    scope:"For a fresh instance of this version, if a new caller input commits in the named active state. View constants require a successful read.",
    limits:"All handler exits, including infeasible ones. No claim of reachability or successful delivery. Reads are assumed read-only. An ignored input may still consume an ID. Samples use simulated services and clocks."};
  const gaps=new Set();
  try {
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.callers.length) return;
    requireThat(same(projection?.viewConstants,plan.viewConstants),"Changed source view metadata");
    const p=await enforcedProgram(compiler,file);
    const claim=callerTable(plan,p);
    // Conditional decisions can have a complete event proof and still
    // share a later state where a new caller input must be ignored.
    // Keep the entire cross product, including handler-only inventories.
    if (!claim.rows.length) return;
    report.claim=claim;
    const fresh=await enforcedProgram(compiler,file,p);
    await sample(p,fresh,report,gaps,rules,tables);
    await certifyReads(compiler,file,p,fresh,report,out);
    report.status="proved";
    report.evidence=stamp(report);
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,185);
  }
  return {...report,gaps:[...gaps]};
}

export function checkedActions(report,digest) {
  if (digest && report?.digest===digest && report.status==="proved" && report.claim?.rows?.length &&
      report.evidence===stamp(report)) return report.claim;
}
