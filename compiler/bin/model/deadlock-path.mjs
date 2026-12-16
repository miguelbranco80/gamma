// The sampler may have missed a stop. Check the whole reported event and
// state sequence, not just the source branch that TLC happened to choose.
// A satisfying assignment is only an input suggestion for guarded replay.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { induct, inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { rename, solve } from "./source-prefix.mjs";
import { model } from "./solver-values.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";

const limits = { bytes:8 << 20, routes:1024, variables:512, maxClockMs:Number.MAX_SAFE_INTEGER };
const eq = (x,y) => "(= " + x + " " + y + ")";
const neg = x => "(not " + x + ")";
const scalar = t => t === "Bool" ? "boolean" : t === "String" ? "string" : "number";

function sequence(plan,machine,trace) {
  let count = 0;
  return trace.map(({action,state,event},i) => {
    requireThat(i ? action?.split("_")[0] === "Step" : action==="Init" && event==="init",
      "This check needs ordinary decisions without ignored, deferred or replayed steps.");
    const from = i ? trace[i-1].state : null;
    const handlers = plan.handlers.filter(h => h.from===from && h.event===(i ? event : null));
    requireThat(handlers.length===1, "Missing or ambiguous source handler.");
    const [h] = handlers;
    const routes = h.routes.filter(r=>r.to===state);
    requireThat(routes.length && (count+=routes.length)<=limits.routes, "Missing or excessive source routes.");
    const timers = plan.timers.filter(t=>t.state===state);
    const [arm] = timers;
    requireThat(timers.length<=1 && (machine.source.states[state]?.timer ?? null)===(arm?.event ?? null) &&
      (!arm || (Number.isSafeInteger(arm.delayMs) && arm.delayMs>=0)), "Unsupported timer declaration.");
    const fire = i && machine.inputs.timers.has(event);
    if (fire) requireThat(machine.source.states[from].timer===event, "No matching state timer.");
    return {h,routes,arm,fire,now:rename(h.vars.now,i)};
  });
}

// Use one disjunction per decision. Link saved data only when a scalar
// expression is available on that route. Drop incoming guards, reply
// availability, caller restrictions and hidden values. They can make
// the real path smaller. Never require timely delivery of a due timer.
function formula(plan,path) {
  requireThat(path.length*plan.smt.length<=limits.bytes, "Source header too large.");
  let header = "";
  const terms = [], stop = [], search = [], variables = [];
  for (const [i,{h,routes,arm,fire,now}] of path.entries()) {
    const local = s => rename(s,i);
    header += local(plan.smt) + "(declare-const due" + i + " Int)\n(declare-const live" + i + " Bool)\n";
    const prior = path[i-1], next = path[i+1];
    const due = "due" + (i-1), live = "live" + (i-1);
    terms.push(local(h.domain));
    if (fire) terms.push(live,"(>= " + now + " " + due + ")");
    for (const [key,x] of Object.entries(h.vars)) {
      if (i && key.startsWith("start.")) {
        const original = path[0].h.vars[key];
        if (original) terms.push(eq(local(x),rename(original,0)));
      } else if (key==="now" || key.startsWith("start.") || key.startsWith("init.") ||
          key==="input" || key.startsWith("input.")) {
        variables.push({id:local(x),field:i+":"+key,type:scalar(h.shape[key] ?? h.slots?.[key])});
      }
    }
    const quiet = [];
    terms.push(or(routes.map(r=>{
      requireThat(r.entered || (prior && r.to===h.from),"Unsupported stay.");
      const branch = [local(r.when)];
      // Re-entry arms a fresh timer even for the same state. A stay keeps
      // the previous generation, unless this very firing consumed it.
      branch.push(eq("live"+i,r.entered ? String(!!arm) : fire ? "false" : live));
      if (arm) branch.push(eq("due"+i,r.entered ? "(+ " + now + " " + arm.delayMs + ")" : due));
      if (next) for (const [key,x] of Object.entries(next.h.vars)) {
        if (key!=="saved" && !key.startsWith("saved.")) continue;
        const written = r.updates[key];
        if (written !== undefined) branch.push(eq(rename(x,i+1),local(written)));
      }
      // A last-step send cannot already have settled. Look for a single
      // branch that leaves no alarm and makes no new request. Ignore older
      // requests and give up the send restriction if cancellation is opaque.
      if (!next) quiet.push(and([...branch,neg("live"+i),
        ...(h.ambient?.cancel ? [] : r.sends.map(s=>neg(local(s.when))))]));
      return and(branch);
    })));
    if (!next) stop.push(or(quiet));
    // These additional restrictions guide the runner only. They play
    // no role in a negative result, even if the chosen schedule fails.
    search.push(local(h.valid), "(<= " + (prior?.now ?? 0) + " " + now + " " + limits.maxClockMs + ")");
  }
  requireThat(variables.length<=limits.variables,"Too many source inputs.");
  return {header,terms:and(terms),stop:and(stop),search:and(search),variables,strings:plan.strings};
}

function assignment(q,path) {
  const base = q.header + "(assert " + and([q.terms,q.stop,q.search]) + ")\n";
  // Prefer starting at zero and prompt firings. A late firing remains
  // possible when that is the only way to follow the model path.
  const zero = eq(path[0].now,0);
  const prompt = and(path.slice(1).map(({now,fire},i)=>eq(now,fire ? "due"+i : path[i].now)));
  const choices = [and([zero,prompt]),zero,prompt,"true"];
  const test = s => "(push 1)\n(assert " + s + ")\n(check-sat)\n(pop 1)\n";
  const answers = solve(base+choices.map(test).join(""),limits).split("\n");
  const selected = choices.find((_,i)=>answers[i]==="sat");
  if (!selected) return;
  const script = base + "(assert " + selected + ")\n(check-sat)\n(get-value (" +
    q.variables.map(v=>v.id).join(" ") + "))\n";
  const answer = solve(script,limits);
  requireThat(answer.startsWith("sat\n"),"No repeatable input assignment.");
  const values = model(q,answer.slice(4));
  return path.map(({h},i)=>{
    const fields = Object.fromEntries(Object.entries(values).filter(([k])=>k.startsWith(i+":"))
      .map(([k,v])=>[k.slice(k.indexOf(":")+1),v]));
    return {event:h.event,fields};
  });
}

export function deadlockPath(compiler,file,p,trace,gaps,{facts,out}={}) {
  const state = trace.at(-1).state;
  const result = {status:"open",state,limits,
    scope:"Fresh starts and successful decisions of this build. The compiler, scalar translation and Z3 are trusted."};
  try {
    const plan = inductionPlan(compiler,file,p.info.digest);
    if (facts) requireThat(facts.digest===plan.digest && facts.status==="proved","Missing matching source certificate.");
    else {
      try { facts = induct(plan,undefined,{statesOnly:true}); }
      catch { gaps.add("no state certificate"); }
    }
    if (facts?.states.some(s=>s.tag===state && s.excluded))
      return { result:{...result,status:"excluded",basis:"state",proof:facts.proof,
        reason:"Source induction excludes " + state + " from every fresh start."} };
    const path = sequence(plan,p.machine,trace);
    const q = formula(plan,path);
    const script = q.header + "(check-sat)\n(assert "+q.terms+")\n(check-sat)\n(assert "+q.stop+")\n(check-sat)\n";
    const answers = solve(script,limits).split("\n");
    requireThat(answers.length===3 && answers[0]==="sat" && answers.every(a=>["sat","unsat","unknown"].includes(a)),
      "Incomplete trace checks.");
    result.proof = {digest:hash(script),expected:answers};
    if (out) {
      result.proof.file = "deadlock-path.smt2";
      writeFileSync(join(out,result.proof.file),script,{flag:"wx"});
    }
    if (answers[1]==="unsat" || answers[2]==="unsat") {
      const route = answers[1]==="unsat";
      return { result:{...result,status:"excluded",basis:route?"path":"work",
        reason:route ? "No fresh execution can follow this exact sequence of events and states." :
          "This sequence cannot end with both the timer and request queues empty."} };
    }
    if (answers.includes("unknown")) gaps.add("unknown trace condition");
    const steps = assignment(q,path);
    if (steps) return { result, inputs(frame,index) {
      const step = steps[index];
      return inputsFor(p,step,frame,gaps).map(input=>input.event?.timerId ?
        {...input,atMs:Math.max(input.atMs,step.fields.now)} : input)
        .filter(input=>Number.isSafeInteger(input.atMs) && valid(p,input));
    } };
  } catch (e) { result.status = "unverified"; result.reason = e.message.slice(0,200); }
  return {result};
}
