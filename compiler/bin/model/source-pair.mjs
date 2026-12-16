// A product of two source programs can guide tests into rare branches.
// A different symbolic target or a private state is insufficient. Only
// report a difference from actual SQLite commits on the same inputs.
import { afterHandoff, handoffs } from "./after-handoff.mjs";
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { comparePath } from "./bound-replay-store.mjs";
import { namedExample, readableExample } from "./example-values.mjs";
import { decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat } from "./load.mjs";
import { fault, inputValues, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { product } from "./source-product.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, literals: 64, pairs: 512, values: inputValues, decisions: 512, replays: 24 };

// A single pump claims the pending group. Try a dispatch that lets
// consecutive ordinary answers beat their deadlines. A timeout needs
// exact equality. Re-evaluate shifted inputs and let both stores check
// every handoff and answer. Keep the original candidates as a fallback.
function schedules(inputs,steps,index,frame) {
  if (!inputs[0]?.event?.attemptId) return inputs;
  const pending = frame.pending.slice();
  let claimAtMs = frame.now;
  for (const { event, fields } of steps.slice(index)) {
    const [kind,tag] = event.split("::");
    if (!tag || ["Expired","UncertainCrash"].includes(tag)) break;
    const i = pending.findIndex(c => c.kind === kind);
    if (i === -1) break;
    const [command] = pending.splice(i,1);
    claimAtMs = Math.max(claimAtMs,fields.now - command.timeoutMs + Number(tag !== "TimedOut"));
  }
  const timeout = steps[index].event.endsWith("::TimedOut"), target = steps[index].fields.now;
  const proposed = [];
  for (const input of inputs) {
    // inputsFor gives a timeout a full interval from the last step.
    // A sibling may have started its clock on an earlier pump.
    const interval = input.atMs - frame.now;
    if (timeout && target >= Math.max(frame.now,interval) && target < input.atMs)
      proposed.push({ ...input, atMs:target });
    if (claimAtMs > frame.now) proposed.push({ ...input, claimAtMs,
      atMs:timeout ? claimAtMs + interval : Math.max(input.atMs,claimAtMs) });
  }
  return [...proposed,...inputs];
}

async function replay(previous,current,proposal,result,gaps,tried) {
  const { steps, target, digest } = proposal;
  const x = result.explored;
  async function visit(frame,index,path) {
    const step = steps[index];
    const inputs = inputsFor(current, step, frame, gaps);
    if (!inputs.length) gaps.add("no matching input");
    for (const input of schedules(inputs,steps,index,frame)) {
      if (x.decisions >= bounds.decisions || x.replays >= bounds.replays) {
        gaps.add("execution budget"); return;
      }
      if (!Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) { gaps.add("elapsedMs"); continue; }
      if (!valid(previous,input) || !valid(current,input)) { x.rejected++; continue; }
      x.decisions++;
      let issued;
      try { issued = decision(current, frame, input); }
      catch (e) {
        if (e instanceof ContractError) { x.guarded++; continue; }
        if (fault(e)) { gaps.add("candidate calculation"); continue; }
        throw e;
      }
      if (!issued.frame) continue;
      const prefix = [...path, { input, steps: issued.steps, queued: issued.queued }];
      if (index + 1 < steps.length) {
        if (JSON.parse(step.to)[1] !== issued.frame.state.tag) continue;
        const change = await visit(issued.frame,index+1,prefix);
        if (change) return change;
        continue;
      }
      const key = JSON.stringify(prefix.map(s => s.input));
      if (tried.has(key)) continue;
      tried.add(key);
      x.replays++;
      try {
        const found = await comparePath(previous,current,prefix);
        x.completed++;
        if (found) return { ...found, target, queryDigest: digest };
      } catch (e) {
        gaps.add("unreplayed");
        result.firstRejection ??= e.message.slice(0,200);
      }
    }
  }
  return visit(undefined,0,[]);
}

export async function sourcePair(compiler,files,e) {
  if (e.compatibility?.status !== "compatible" || e.proof?.status !== "unverified" || e.search?.change ||
      e.boundReplay?.trials.some(t => t.change) || e.previousExpressions?.firstFailure || e.currentExpressions?.firstFailure ||
      e.currentInduction?.status !== "proved" || e.previousInduction?.status !== "proved") return;
  const tried = new Set();
  const digests = [e.previousInduction.digest,e.currentInduction.digest];
  let built;
  async function build() {
    if (built) return built;
    const pair = await Promise.all(files.map(async (file,i) => {
      const p = await enforcedProgram(compiler,file,await program(compiler,file));
      requireThat(p.info.digest === digests[i], "Build changed since paired search");
      requireThat(!p.machine.local, "A local worker needs paired execution");
      return p;
    }));
    requireThat(pair[0].key === pair[1].key, "Different start keys");
    built = pair;
    return built;
  }
  const inputs = { compiler, files, digests, e, build, tried };
  const base = await search(inputs,"base");
  const guidance = {views:"public view",alarms:"timed decision",follow:"after request"};
  for (const mode of Object.keys(guidance)) {
    if (base.change) break;
    const pass = await search(inputs,mode);
    if (!pass) continue;
    const { change, programs, explored, gaps, status, error, firstRejection } = pass;
    base[mode] = { explored, gaps, status, error, firstRejection, ...(mode!=="views" && {bounds:pass.bounds}) };
    if (change) {
      base.change = { ...change, guidance:guidance[mode] };
      base.programs = programs;
      base.status = "changed";
    } else if (status==="sampled" && base.status==="no-replay") base.status = status;
  }
  return base;
}

async function search(inputs,mode) {
  const { compiler, files, digests, e, build, tried } = inputs;
  const views = mode==="views";
  const gaps = new Set();
  const explored = { pairs:0, targets:0, paths:0, satisfiable:0, assignments:0, decisions:0,
    rejected:0, guarded:0, replays:0, completed:0 };
  const result = { status:"unverified", bounds, explored,
    scope:"Two fresh SQLite runs with guards, identical inputs and simulated replies. No live upgrades or actual recipients.",
    limits:"Scalar fields, control changes and request arguments guide the search. Separate passes target views, timed decisions and one step after selected requests. Private states may differ. Misses give no proof of equivalence." };
  try {
    if (mode==="follow") {
      const starts = handoffs(e);
      if (!starts.length) return;
      const pair = await build();
      const pass = await afterHandoff(pair,starts,tried);
      if (pass.change) {
        const other = await readableExample(...pair,pass.change,pass.explored,pass.bounds);
        if (other) pass.change = {...other,seed:pass.change.seed};
      }
      return pass;
    }
    let versions,plans,plan,targets;
    if (mode==="alarms") {
      if (!inputs.timed) return;
      ({plan,targets} = inputs.timed);
      explored.pairs = inputs.timed.pairs;
      // Ask about a timer that can change issued work or active alarms.
      // Keep shorter, productive reply routes first. A missed proposal
      // is inconclusive, including one lost by skipping a plain stay.
      targets = targets.filter(t=>t.rank===0 && plan.timers.some(c=>c.event===t.h.event && c.state===t.h.from));
      if (!targets.length) return;
      explored.targets = targets.length;
      const reply = h=>Number(!!h.event?.includes("::"));
      const handlers = plan.handlers.map(h=>({...h,routes:h.routes.filter(r=>
        r.entered || Object.entries(r.updates).some(([k,v])=>h.vars[k]!==v)
      )})).sort((a,b)=>reply(b)-reply(a));
      plan = {...plan,handlers};
      result.bounds = {...bounds,paths:84,perGoal:28,frontier:1300};
    } else {
      plans = files.map((file,i)=>inductionPlan(compiler,file,digests[i],{views}));
      if (views && plans.some(p=>!p.handlers.some(h=>h.routes.some(r=>r.views)))) return;
      ({plan,targets} = product(...plans,explored,gaps,bounds,{views}));
      if (!views && plan.timers.length) inputs.timed = {plan,targets,pairs:explored.pairs};
    }
    for (const choice of proposals(plan,targets,result,gaps,result.bounds)) {
      if (!versions) {
        versions = await build();
        result.programs = versions.map(p => p.info);
      }
      const change = await replay(...versions,choice,result,gaps,tried);
      if (change) {
        let named;
        if (views) named = await namedExample(...versions,change,explored,bounds,plans[1]);
        if (mode==="alarms") named = await readableExample(...versions,change,explored,result.bounds);
        result.change = named ? { ...named, target:change.target, queryDigest:change.queryDigest } : change;
        break;
      }
      if (explored.decisions >= bounds.decisions || explored.replays >= bounds.replays) { gaps.add("execution budget"); break; }
    }
    result.status = result.change ? "changed" : explored.completed ? "sampled" : "no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps:[...gaps] };
}
