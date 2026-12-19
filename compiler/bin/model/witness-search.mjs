// The model suggests the order. Generated decisions narrow down data.
// A positive result always needs a new, uninstrumented build and SQLite.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { limits as textLimits, textSplits } from "./text-splits.mjs";
import { requireThat } from "./load.mjs";
import { actions, starts } from "./decision-model.mjs";
import { decision, replySeeds } from "./guided-replay.mjs";
import { candidates } from "./compare-probe.mjs";
import { program } from "./upgrade-store.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { evaluate, endpoints, modelStep } from "./witness-condition.mjs";
import { committed } from "./witness-store.mjs";
import { localSample } from "./witness-local.mjs";
import { admittedPaths, limits as admissionLimits, seeds as admissionSeeds } from "./witness-admission-inputs.mjs";

export const bounds = { arguments:8, payloads:8, probes:3, replay:4, elapsedMs:30*86400000,
  steps:32, guided:4096, alternate:1024, extraDepth:8, sqlite:16 };

function unsupportedReason(term) {
  if (term[0]==="unsupported") return true;
  return term.slice(1).some(child=>Array.isArray(child) && unsupportedReason(child));
}

export async function search(compiler, file, p, term, witness) {
  const row = { term, status:"unsupported" };
  if (unsupportedReason(term)) return { ...row,reason:"Witness contains an unsupported observation" };
  const model=witness.trace;
  if (model.some(s=>s.action==="ClockAdvancePastSafe")) return { ...row,reason:"Needs explicit elapsed clock step" };
  if (model.length>bounds.steps) return { ...row,reason:"Witness exceeds the search depth" };
  if (p.machine.local?.role==="writer" || p.machine.local && model.some(s=>s.event===p.machine.local.reply)) {
    try { return await localSample(compiler,file,p,row,model); }
    catch (e) { return { ...row,reason:e.message }; }
  }
  const stats=row.explored={ guided:0, alternate:0, matched:0, sqlite:0 };
  const gaps=new Set(), root={ path:[], sent:[], trace:[] };
  let plain, words, proposal;
  function* choices(prior, guided) {
    const mode=proposal?"admission":words?"text":guided?"guided":"alternate";
    const limit=proposal?admissionLimits.attempts:words?textLimits.attempts:bounds[mode];
    const seeds=proposal ? admissionSeeds(p,proposal,prior,gaps) :
      prior.frame ? actions([p],[prior.frame],bounds,gaps) : starts([p],bounds);
    const inputs=guided ? replySeeds(model[prior.trace.length],seeds) : seeds;
    for (const { input, execute } of candidates([p],words?words.enrich(inputs):inputs,bounds.probes)) {
      if (stats[mode]>=limit || stats.sqlite>=bounds.sqlite) { gaps.add("limit"); return; }
      stats[mode]++;
      const {event}=input;
      if (guided && (event?.kind ?? "init")!==model[prior.trace.length]?.event) continue;
      if (event?.kind.includes("::") && !event.attemptId) { gaps.add("local answer"); continue; }
      if (event?.kind.endsWith("::TimedOut") && input.atMs===prior.frame.now) continue;
      let step;
      try { step=execute(()=>decision(p,prior.frame,input)); }
      catch (error) {
        if (![ArithmeticError,ContractError,RefinementError,ProtocolError].some(e=>error instanceof e)) throw error;
        if (error instanceof ContractError && proposal && prior.trace.length+1===proposal.steps.length)
          proposal.refused?.();
        gaps.add(error.name);
        continue;
      }
      if (!step.frame) continue;
      const observed=step.steps.map((s,i)=>i?s:{...s,input});
      if (guided && !observed.every((s,i)=>modelStep(model[prior.trace.length+i],s))) continue;
      if (proposal?.other) {
        const target=proposal.steps[prior.trace.length], [s]=observed;
        if (observed.length!==1 || s.deferred || s.ignored ||
            s.state!==target.to || s.event!==(target.event??"init")) continue;
      }
      const trace=[...prior.trace,...observed];
      if (guided) stats.matched=Math.max(stats.matched,trace.length);
      const sent=[...prior.sent,...step.queued.flat().map(c=>c.kind)];
      const frame=step.frame;
      const facts={...endpoints(p,frame.state),trace,sent,pending:frame.pending.map(c=>c.kind)};
      const check=evaluate(term,facts);
      const path=[...prior.path,{input,steps:step.steps}];
      yield { trace, sent, frame, path, check, terminal:facts.terminal };
    }
  }

  async function accept(next,guided) {
    if (!next.check.holds) return;
    plain ??= await beforeHandoff(compiler,file,await program(compiler,file,p));
    requireThat(plain.info.digest===p.info.digest,"Build changed during search");
    stats.sqlite++;
    try {
      const path=JSON.parse(JSON.stringify(next.path));
      const result=await committed({ ...plain,linear:p.linear },term,path,guided?model:undefined);
      return { status:guided?"replayed":"other-execution", ...result };
    } catch (e) { row.firstFailure ??= e.message; }
  }
  // Never use matching state names as evidence that a view predicate held.
  const visited=new Set();
  async function follow(prior,exact=true) {
    const length=exact?model.length:proposal.steps.length;
    for (const next of choices(prior,exact)) {
      if (next.trace.length===length) {
        const result=await accept(next,exact);
        if (result) return result;
      } else if (next.trace.length<length && !next.terminal) {
        const key=JSON.stringify([next.trace.length,next.frame,next.check.atoms]);
        if (visited.has(key)) continue;
        visited.add(key);
        const result=await follow(next,exact);
        if (result) return result;
      }
    }
  }
  // An impossible endpoint does not disprove a disjunction. A different
  // committed history can satisfy the original witness in its own right.
  async function alternate() {
    visited.clear();
    const queue=[root];
    for (const prior of queue) {
      for (const next of choices(prior,false)) {
        const result=await accept(next,false);
        if (result) return result;
        if (next.terminal || next.path.length>=bounds.extraDepth) continue;
        const key=JSON.stringify([next.frame,next.check.atoms]);
        if (!visited.has(key)) { visited.add(key); queue.push(next); }
      }
      if (stats.alternate>=bounds.alternate || stats.sqlite>=bounds.sqlite) break;
    }
  }
  // Keep the ordinary path and alternative search budgets. A split
  // only changes input data. The same formula, attempts, guards and
  // independent storage replay still have to match.
  async function byText() {
    if (stats.sqlite>=bounds.sqlite) return;
    try { words=textSplits(compiler,file,p); }
    catch { gaps.add("text plan unavailable"); return; }
    if (!words) return;
    row.text={...words.stats,limits:textLimits};
    if (words.stats.limited) gaps.add("text split limit");
    if (!words.enrich) { words=undefined; return; }
    stats.text=0;
    visited.clear();
    try { return await follow(root); }
    finally { words=undefined; }
  }
  // Leave existing examples, including other paths, first in line.
  // Every proposal goes through the same evaluator and SQLite transaction.
  async function byAdmission() {
    if (stats.sqlite>=bounds.sqlite) return;
    for (const suggestion of admittedPaths(compiler,file,p,model,row,gaps,bounds)) {
      if (stats.admission>=admissionLimits.attempts || stats.sqlite>=bounds.sqlite) { gaps.add("limit"); return; }
      proposal=suggestion;
      visited.clear();
      try {
        const result=await follow(root,!proposal.other);
        if (result) return result;
      } finally { proposal=undefined; }
    }
  }
  try {
    const result=await follow(root) ?? await byText() ?? await alternate() ?? await byAdmission();
    if (result) return { ...row, ...result, gaps:[...gaps] };
    return { ...row,status:"unreplayed",gaps:[...gaps],reason:"No committed witness in the bounded search" };
  } catch (e) { return { ...row,reason:e.message,gaps:[...gaps] }; }
}
