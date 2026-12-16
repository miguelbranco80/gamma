// Ask for a different value on a single coordinate, or for one concrete
// issue of an already checked copy. Only the resulting SQLite rows count.
import { ContractError } from "../../../runtime/src/index.ts";
import { readableInputs } from "./example-values.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and } from "./induction-logic.mjs";
import { requireThat,same,wireKey } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault,inputsFor,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {...prefixLimits,goals:30,paths:48,perGoal:14,assignments:20,decisions:300,replays:12};
const at = (obj,path)=>path.split(".").reduce((v,k)=>v?.[wireKey(k)],obj);

function targets(groups) {
  const all=[];
  for (const {h,parts,rows} of groups) {
    for (const row of rows) {
      if (row.source.startsWith("saved") && rows.some(x=>x.request===row.request &&
          x.source.startsWith("input") && x.complete)) continue;
      const missing = row.fields.filter(f=>!f.equal);
      // Exercise one fully proved write too. A universal conditional
      // result by itself need not have any reachable examples.
      if (!missing.length && (!row.name || row.kind!=="write")) continue;
      const rank = missing.length ? (missing.length===1 ? 0 : 1) : 2;
      for (const f of missing.length ? missing : [null]) for (const {r,s} of parts) {
        const clauses = [r.when,s.when];
        if (f) {
          const a = s.fields[f.a], b = h.vars[f.b];
          if (a===undefined || b===undefined) continue;
          clauses.push("(distinct "+a+" "+b+")");
          if (f.type==="Nat") all.push({h,r:{...r,when:and([...clauses,"(> "+a+" 0)","(> "+b+" 0)"])},
            target:{row,f,rank}});
        }
        all.push({h,r:{...r,when:and(clauses)},target:{row,f,rank}});
      }
    }
  }
  return all.sort((a,b)=>a.target.rank-b.target.rank);
}

async function confirm(p,path) {
  return scriptedRun(p,async run=>{
    const trace = [], expected = [];
    let before, requests;
    for (const step of path) {
      if (trace.length) before = run.state();
      const n = expected.length;
      const delivered = await commitStep(run,step);
      requests = checkCommands(run,expected,step).slice(n);
      if (!same(run.state(),step.frame.state)) throw new RequestMismatch("Stored state differs before comparing records");
      trace.push({ atMs:step.input.atMs,...delivered });
    }
    return {trace,before,requests};
  },{startMs:path[0].input.atMs});
}

export function observeRecords(result,witness) {
  const {before,trace,requests} = witness, init = trace[0].init, event = trace.at(-1).event;
  const index = result.traces.push(witness)-1;
  for (const row of result.rows) {
    if ((before?.tag??null)!==row.from || (event?.kind??null)!==row.event) continue;
    for (const cmd of requests) {
      if (cmd.kind!==row.operation) continue;
      const values = {saved:before?.value,input:event?.payload,start:init,init,sent:cmd.payload};
      const ref = {trace:index,attemptId:cmd.attemptId};
      for (const f of row.fields) {
        const a = at(values,f.a), b = at(values,f.b);
        if (a===undefined || b===undefined) throw new RequestMismatch("Missing record coordinate "+f.a+" or "+f.b);
        if (f.sibling && !same(a,at(values,f.sibling))) throw new RequestMismatch("Sibling field equality contradicted");
        if (same(a,b)) continue;
        if (f.equal) {
          result.disagreement = {...ref,field:f,actual:a,original:b,error:"Queued field contradicts a proved equality"};
          return;
        }
        f.different ??= {...ref,actual:a,original:b};
      }
      row.witness ??= ref;
    }
  }
}

function readable(p,path,x,row,f) {
  if (f?.type!=="String") return;
  for (const trace of readableInputs(path.map(s=>s.input),wireKey(f.b.split(".").at(-1)))) {
    let frame;
    const trial = [];
    for (const [i,input] of trace.entries()) {
      if (x.decisions>=bounds.decisions || !valid(p,input)) break;
      ++x.decisions;
      let next;
      try { next = decision(p,frame,input); } catch { break; }
      if (!same(next.steps,path[i].steps)) break;
      trial.push({input,...next});
      frame = next.frame;
    }
    if (trial.length!==path.length) continue;
    const init = trace[0].init;
    const values = {init,start:init,input:trace.at(-1).event?.payload,saved:trial.at(-2)?.frame.state.value};
    if (trial.at(-1).queued.flat().some(c=>c.kind===row.operation &&
        !same(at({sent:c.payload},f.a),at(values,f.b)))) return trial;
  }
}

export async function sampleRecords(compiler,file,p,plan,groups,result,gaps) {
  const goals = targets(groups);
  if (!goals.length) return;
  if (p.machine.local) { gaps.add("Local calls need a peer"); return; }
  result.bounds = bounds;
  const x = result.explored = {paths:0,satisfiable:0,assignments:0,decisions:0,replays:0};
  const tried = new Set();
  let fresh;
  const full = ()=>result.disagreement || x.decisions>=bounds.decisions || x.replays>=bounds.replays;
  async function visit(steps,frame,path,target) {
    const step = steps[path.length];
    if ((frame?.state.tag??null)!==step.from) return;
    for (const input of inputsFor(p,step,frame,gaps)) {
      if (full()) return;
      if (!valid(p,input) || input.atMs>bounds.elapsedMs) continue;
      x.decisions++;
      let next;
      try { next = decision(p,frame,input); }
      catch (e) {
        if (fault(e) || e instanceof ContractError) { gaps.add(e.name); continue; }
        throw e;
      }
      if (next.frame?.state.tag!==step.to || next.steps.length!==1 || next.steps[0].deferred || next.steps[0].ignored) continue;
      const prefix = [...path,{input,...next}];
      if (prefix.length<steps.length) {
        if (await visit(steps,next.frame,prefix,target)) return true;
        continue;
      }
      const {row,f} = target;
      if (!next.queued.flat().some(c=>c.kind===row.operation)) continue;
      const key = JSON.stringify(prefix.map(q=>q.input));
      if (tried.has(key)) continue;
      tried.add(key);
      fresh ??= await program(compiler,file,p);
      requireThat(fresh.info.digest===plan.digest,"Build changed before request replay");
      ++x.replays;
      const trial = readable(p,prefix,x,row,f);
      try { observeRecords(result,await confirm(fresh,trial??prefix)); }
      catch (e) {
        if (e instanceof RequestMismatch) { result.disagreement={error:e.message}; return; }
        gaps.add(e.message.slice(0,128)); continue;
      }
      if (!f || f.different) return true;
    }
  }
  // Prefer state-changing replies in the search only. No proof depends on this ordering.
  const reply = h=>Number(!!h.event?.includes("::"));
  const handlers = plan.handlers.map(h=>({...h,routes:h.routes.filter(r=>
    r.entered || r.sends.length || Object.entries(r.updates).some(([k,v])=>h.vars[k]!==v)
  )})).sort((a,b)=>reply(b)-reply(a));
  for (const {steps,target} of proposals({...plan,handlers},goals,result,gaps,bounds)) {
    if (target.f ? target.f.different : target.row.witness) continue;
    await visit(steps,undefined,[],target);
    if (full()) { gaps.add("execution budget"); break; }
  }
}
