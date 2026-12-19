// Composition by disjoint registers. Every monitor sees every enabled
// step, in order, including repeated commands inside one decision.
import { and } from "../model/induction-logic.mjs";
import { requireThat, wireKey } from "../model/load.mjs";
import { choose, eq, fields, implies, not } from "./graph.mjs";
import { committed } from "./questions.mjs";

export function together(...observers) {
  const registers = {};
  for (const o of observers) for (const [k,v] of Object.entries(o.registers)) {
    requireThat(!Object.hasOwn(registers,k),"Overlapping observers");
    registers[k] = v;
  }
  return {
    registers,
    facts:s=>observers.flatMap(o=>o.facts(s)),
    move(edge,pre,fresh,post) {
      const all = { updates:{}, observations:[] };
      for (const o of observers) {
        const { updates,observations = [] } = o.move(edge,pre,fresh,post);
        for (const [k,v] of Object.entries(updates)) {
          requireThat(Object.hasOwn(o.registers,k),"Observer wrote outside its registers");
          all.updates[k] = v;
        }
        all.observations.push(...observations);
      }
      return all;
    },
    questions:model=>observers.flatMap(o=>o.questions(model))
  };
}

export function collect(model,descriptions) {
  const queries = new Map(descriptions.map(d=>[d.id,{ ...d,cases:[] }]));
  requireThat(queries.size === descriptions.length,"Duplicate monitor question");
  for (const step of model.steps) for (const { id,good,when } of step.observations) {
    const q = queries.get(id);
    if (q) q.cases.push(committed(step,good,when));
  }
  return [...queries.values()];
}

// Compare fields across issues, retaining the first command independently
// of the machine's mutable data. A regularity alone is not an owner rule.
export function issues(graph,operation,windowMs,segment) {
  const sends = graph.edges.flatMap(e=>e.r.sends.filter(s=>s.operation === operation));
  requireThat(sends.length && graph.world.remote.has(operation),"No remote issues of " + operation);
  const shape = Object.assign({},...sends.map(s=>s.shape));
  if (sends.some(s=>"safeUntil" in s)) shape.safeUntil = "Instant";
  if (windowMs !== undefined) requireThat(Number.isSafeInteger(windowMs) && windowMs > 0 && shape.safeUntil,
    "Expected a positive window on an operation with a cutoff");
  const id = key => (segment ? "ticket/" : "issue/") + operation + "/" + key;
  const first = key => "@" + id(key), seen = first("seen");
  const registers = { [seen]:{type:"Bool",initial:"false"} };
  const descriptions = [];
  const ask = (key,label,kind,quantifier="every") => descriptions.push({
    id:id(key), label:label+(segment ? " while the same ticket is first" : ""), operation, kind, quantifier, field:key,
    boundary:quantifier === "some" ? "outbox" : "attempt",
    ...(segment && {scope:"ticket"}),
    ...(key === "window" && { windowMs })
  });
  ask("repeat","can issue " + operation + " twice","repeat","some");
  for (const [key,type] of Object.entries(shape)) {
    registers[first(key)] = { type };
    ask(key,operation + " keeps " + key,"stable");
  }
  if (shape.safeUntil && !segment) ask("before",operation + " issues before the original cutoff","before");
  if (windowMs) ask("window",operation + " starts with the requested window","window");

  function facts(state) {
    const guesses = [true,false].map(b=>({ a:seen,op:"==",b }));
    for (const [key,type] of Object.entries(shape)) {
      if (type === "String") guesses.push(...graph.words.candidates(first(key),v=>v[seen]));
      for (const [field,t] of Object.entries({ ...graph.plan.context,...fields(state) })) {
        if (t !== type || field.includes("#")) continue;
        const a = first(key);
        guesses.push({ name:a+" = "+field,
          test:v=>implies(v[seen],eq(v[a],v[field])) });
      }
    }
    return guesses;
  }
  function move(edge,pre,fresh) {
    const {h,r} = edge;
    const updates = {}, observations = [];
    const scope = segment?.(edge,pre);
    let prior = scope ? and([pre[seen],not(scope.reset)]) : pre[seen];
    if (scope) updates[seen] = prior;
    for (const s of r.sends) if (s.operation === operation) {
      const when = scope ? and([s.when,scope.active]) : s.when;
      const retry = and([when,prior]);
      observations.push({ id:id("repeat"),when:retry,good:"true" });
      for (const [key,type] of Object.entries(shape)) {
        const k = first(key), old = updates[k] ?? pre[k];
        const value = key === "safeUntil" ? s.safeUntil : s.fields[key];
        observations.push({ id:id(key),when:retry,good:value ? eq(value,old) : null });
        if (key === "safeUntil" && !segment) {
          observations.push({ id:id("before"),when:s.when,
            good:value ? `(< ${h.vars.now} ${choose(prior,old,value)})` : null });
          if (windowMs) observations.push({ id:id("window"),when:and([s.when,not(prior)]),
            good:value ? eq(value,`(+ ${h.vars.now} ${windowMs})`) : null });
        }
        updates[k] = choose(and([when,not(prior)]),value ?? fresh(type),old);
      }
      prior = choose(when,"true",prior);
      updates[seen] = prior;
    }
    return { updates,observations };
  }
  return { registers,facts,move,questions:model=>collect(model,descriptions) };
}

function value(command,key) {
  if (key === "safeUntil") return command.safeUntilMs;
  return key.split(".").slice(1).reduce((v,k)=>v?.[wireKey(k)],command.payload);
}

// Use actual SQL commands for a publication. Proposals rejected by an
// executable contract are distinct evidence, even for the same command.
export function issueObservation(question,result) {
  const groups = new Map();
  let offset = 0;
  for (const [i,step] of result.history.entries()) {
    const n = step.issued ?? 0;
    requireThat(Number.isSafeInteger(n) && n >= 0 && offset+n <= result.commands.length &&
      (!step.rolledBack || !n) && (!step.proposed || step.rolledBack),"Different committed command history");
    const added = result.commands.slice(offset,offset+n);
    offset += n;
    const key = question.scope === "ticket" ? result.checkpoints[i].headSeq : 0;
    if (key === null) continue;
    requireThat(Number.isSafeInteger(key),"Missing ticket at issue");
    function include(commands,proposed) {
      for (const command of commands) if (command.kind === question.operation) {
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push({command,decision:i+1,at:step.input.atMs,proposed});
      }
    }
    include(added,false);
    // A rule may reject a changed value before the insert. It must
    // never supply a missing occurrence to an outbox witness.
    if (question.boundary === "attempt") include(step.proposed ?? [],true);
  }
  requireThat(offset === result.commands.length,"Unattributed committed command");
  for (const records of groups.values()) {
    const finding = compareIssues(question,result,records);
    if (finding) return finding;
  }
}

function compareIssues(question,result,records) {
  const first = records[0], { field,kind } = question;
  const where = i => {
    const {decision,proposed} = records[i];
    return {stage:proposed ? "proposal" : result.history[decision]?.replay ? "decision inside commit" : "publication",
      decision,occurrence:i+1};
  };
  if (kind === "repeat") {
    if (records.length < 2) return;
    const attempts = records.slice(0,2).map(r=>r.command.attemptId);
    requireThat(attempts.every(Number.isSafeInteger) && attempts[0] < attempts[1] &&
      !first.proposed && !records[1].proposed,"Missing distinct outbox occurrences");
    return {holds:true,...where(1),firstDecision:first.decision,attempts};
  }
  if (kind === "window") return {
    holds:first.command.safeUntilMs === first.at + question.windowMs, ...where(0)
  };
  if (kind === "before") {
    const i = records.findIndex(r=>r.at >= first.command.safeUntilMs);
    return i < 0 ? undefined : { holds:false,...where(i),cutoff:first.command.safeUntilMs,at:records[i].at };
  }
  if (kind === "stable" && records.length > 1) {
    const original = value(first.command,field);
    const i = records.findIndex(r=>value(r.command,field) !== original);
    if (i >= 0) {
      const remaining = [first,records[i]].map(r=>result.checkpoints?.[r.decision-1]?.tickets);
      return { holds:false,...where(i),firstDecision:first.decision,
        ...(remaining.every(Number.isInteger) && {remaining}),original,changed:value(records[i].command,field) };
    }
  }
}
