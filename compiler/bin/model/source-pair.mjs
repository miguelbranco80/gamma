// A product of two source programs can guide tests into rare branches.
// A different symbolic target or a private state is insufficient. Only
// report a difference from actual SQLite commits on the same inputs.
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { comparePath } from "./bound-replay-store.mjs";
import { namedExample } from "./example-values.mjs";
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
  const base = await search(compiler,files,e,tried,false);
  if (base.change) return base;
  const visible = await search(compiler,files,e,tried,true);
  if (!visible) return base;
  const { change, programs, explored, gaps, status, error, firstRejection } = visible;
  base.views = { explored, gaps, status, error, firstRejection };
  if (change) {
    base.change = { ...change, guidance:"public view" };
    base.programs = programs;
    base.status = "changed";
  } else if (status==="sampled" && base.status==="no-replay") base.status = status;
  return base;
}

async function search(compiler,files,e,tried,views) {
  const gaps = new Set();
  const explored = { pairs:0, targets:0, paths:0, satisfiable:0, assignments:0, decisions:0,
    rejected:0, guarded:0, replays:0, completed:0 };
  const result = { status:"unverified", bounds, explored,
    scope:"Two fresh SQLite runs with guards, identical inputs and simulated replies. No live upgrades or actual recipients.",
    limits:"Scalar fields, control changes and request arguments guide the search. Also try a separate search for public views under the same limits. Private states may differ. Misses give no proof of equivalence." };
  try {
    const plans = files.map((file,i) => inductionPlan(compiler,file,(i ? e.currentInduction : e.previousInduction).digest,{views}));
    if (views && plans.some(p=>!p.handlers.some(h=>h.routes.some(r=>r.views)))) return;
    const { plan,targets } = product(...plans,explored,gaps,bounds,{views});
    let versions;
    for (const choice of proposals(plan,targets,result,gaps)) {
      if (!versions) {
        versions = await Promise.all(files.map(async (file,i) => {
          const p = await enforcedProgram(compiler,file,await program(compiler,file));
          requireThat(p.info.digest === plans[i].digest, "Build changed since paired search");
          requireThat(!p.machine.local, "A local worker needs paired execution");
          return p;
        }));
        requireThat(versions[0].key === versions[1].key, "Different start keys");
        result.programs = versions.map(p => p.info);
      }
      const change = await replay(...versions,choice,result,gaps,tried);
      if (change) {
        const named = views && await namedExample(...versions,change,explored,bounds,plans[1]);
        result.change = named ? { ...named, target:change.target, queryDigest:change.queryDigest } : change;
        break;
      }
      if (explored.decisions >= bounds.decisions || explored.replays >= bounds.replays) { gaps.add("execution budget"); break; }
    }
    result.status = result.change ? "changed" : explored.completed ? "sampled" : "no-replay";
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps:[...gaps] };
}
