// Ordinary recovery starts from a few examples. An external operation
// may need several matching callers before there is any work to kill.
// Solve for their public inputs, then let a fresh worker do everything.
import { ContractError } from "../../../runtime/src/index.ts";
import { inductionPlan } from "./induction.mjs";
import { and } from "./induction-logic.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { session, Unsupported } from "./recovery.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";

function script(p,steps,gaps) {
  let args, previous;
  const path = [];
  for (const step of steps) {
    const input = inputsFor(p,step,previous,gaps).find(x=>valid(p,x));
    if (!input || !Number.isSafeInteger(input.atMs)) return;
    if (!previous) {
      if (!input.init || input.atMs!==0) return;
      args = input.init;
      previous = {now:0,context:p.machine.extractContext(args)};
    } else {
      if (input.atMs<previous.now || !p.machine.inputs.events.has(input.event.kind)) return;
      previous.now = input.atMs;
      path.push({atMs:input.atMs,event:{...input.event,eventId:"input-"+path.length}});
    }
  }
  path.push({atMs:previous.now});
  if (Buffer.byteLength(JSON.stringify({args,path}))<=32768) return {args,path};
}

// Stop before returning an adapter answer. Its value must not influence
// which write we say was issued. A separate process must reach every
// chosen site with the same exact claim and saved rows.
async function sites(p,{steps,target,digest},{args,path},gaps) {
  const stop = new Error("End of caller prefix"), found = [];
  let index = 0, dispatching = false;
  const run = session(p,{hit(cut,{kind,state,claim,sibling}) {
    index++;
    if (!dispatching) return;
    requireThat(kind===target.operation && claim?.claimGen===1 && !sibling &&
      ["before-write","after-write","read-in-flight"].includes(cut),"Unexpected handoff after caller inputs");
    found.push({args,path,index,cut,kind,state,claim,slot:0,fromCaller:digest,
      checkpoint:hash(JSON.stringify(run.snapshot()))});
    if (cut!=="before-write") throw stop;
  }});
  try {
    run.start(args);
    for (const [i,action] of path.entries()) {
      const {state,work,buffered,timers} = run.saved();
      if (state.tag!==(steps[i].to ?? target.to) || buffered || timers.some(t=>t.dueAtMs<=action.atMs)) return;
      if (action.event) {
        if (work.length) return;
      } else {
        if (work.length!==1 || work[0].kind!==target.operation || work[0].status!=="Pending" ||
            work[0].safeUntilMs!=null && work[0].safeUntilMs<=action.atMs) return;
        dispatching = true;
      }
      await run.apply(action);
    }
  } catch (e) {
    if (e===stop) {
      const read = p.layout.operations[target.operation].mode==="read";
      requireThat(read ? found.length===1 && found[0].cut==="read-in-flight" :
        found.length===2 && found[0].cut==="before-write" && found[1].cut==="after-write" &&
          same(found[0].claim,found[1].claim),"Incomplete caller handoff");
      return found;
    }
    if (!(e instanceof ContractError || e instanceof Unsupported || fault(e))) throw e;
    gaps.add(e.message);
  } finally { run.close(); }
}

export async function callerCrashes(compiler,file,p,cases,bounds,gaps) {
  if (p.writer || cases.length>=bounds.crashes || !p.machine.inputs.events.size) return;
  const missing = new Set(Object.entries(p.layout.operations)
    .filter(([,op])=>["read","write"].includes(op.mode)).map(([kind])=>kind));
  for (const c of cases) if (c.cut==="read-in-flight" || c.cut.endsWith("-write")) missing.delete(c.kind);
  if (!missing.size) return;
  const plan = inductionPlan(compiler,file,p.digest);
  const handlers = plan.handlers.filter(h=>h.from===null || p.machine.inputs.events.has(h.event));
  const targets = [];
  for (const h of handlers) if (h.from!==null) for (const r of h.routes) for (const s of r.sends) {
    if (missing.has(s.operation)) targets.push({h,goal:and([r.when,s.when]),target:{operation:s.operation,to:r.to}});
  }
  if (!targets.length) return;
  const limits = {...prefixLimits,steps:bounds.depth,frontier:256,perGoal:5,paths:24,assignments:12,exampleMagnitude:1};
  const audit = {missing:[...missing],limits,explored:{assignments:0},starts:[],added:[],skipped:0};
  const notes = new Set();
  try {
    for (const proposal of proposals({...plan,handlers},targets,audit,notes,limits)) {
      const {operation} = proposal.target;
      if (!missing.has(operation)) continue;
      const scriptInput = script(p,proposal.steps,notes);
      const found = scriptInput && await sites(p,proposal,scriptInput,notes);
      if (!found) { audit.skipped++; continue; }
      if (cases.length+found.length>bounds.crashes) {
        gaps.add("Additional crash points beyond the limit");
        continue;
      }
      audit.starts.push({id:proposal.digest,args:structuredClone(scriptInput.args)});
      for (const site of found) {
        audit.added.push({caseIndex:cases.length,operation,cut:site.cut});
        cases.push(site);
      }
      missing.delete(operation);
      if (!missing.size || cases.length===bounds.crashes) break;
    }
  } catch (e) {
    if (e.code!=="ENOENT" || e.path!=="z3") throw e;
    notes.add("Z3 unavailable for additional caller inputs");
  }
  audit.gaps = [...notes];
  return audit;
}
