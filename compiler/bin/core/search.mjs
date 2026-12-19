// Bounded symbolic execution of the same steps as induction. Select a
// whole prefix in one query. An unsatisfiable search proves nothing about
// reachability. Timers and reply schedules are proposals for the runner.
import { and, or } from "../model/induction-logic.mjs";
import { hash, requireThat } from "../model/load.mjs";
import { model as values } from "../model/solver-values.mjs";
import { fields, eq, implies, sort } from "./graph.mjs";
import { goal } from "./questions.mjs";
import { z3 } from "./proof.mjs";

const at = (expression,i) => expression.replace(/\b(x|t|aux)(\d+)\b/g, (_,prefix,n) => prefix + i + "_" + n);
const inputKind = type => type === "String" ? "string" : type === "Bool" ? "boolean" : "number";
const isSaved = k => k === "saved" || k.startsWith("saved.");
const isContext = k => k.startsWith("start.");

// Backwards distances in the control graph only prune the search. Edges
// that cannot reach any question in the remaining steps are irrelevant.
function distances(steps,question) {
  const out = new Map(question.cases.map(c => [c.node.h.from,1]));
  for (let more = true; more;) {
    more = false;
    for (const { h,r } of steps) {
      const n = out.get(r.to) + 1;
      if (n < (out.get(h.from) ?? Infinity)) {
        more = true;
        out.set(h.from,n);
      }
    }
  }
  return out;
}

// A join compared with an incoming value can tell us how to construct
// that value from literals, context and other fields. The solver's text
// IDs model equality only. These suggestions never constrain a proof.
function assemble(plan, h, data) {
  const words = new Map(plan.strings.map((s,i) => [String(i),s]));
  for (const [k,id] of Object.entries(h.vars)) if (typeof data[k] === "string") words.set(id,data[k]);
  const computed = new Set();
  for (const [id,a,b] of plan.joins) if (words.has(a) && words.has(b)) {
    if (words.get(a).length + words.get(b).length > 8192) continue;
    words.set(id,words.get(a)+words.get(b));
    computed.add(id);
  }
  const result = {};
  for (const [a,b] of plan.textComparisons) {
    const [key,join] = computed.has(b) ? [a,b] : [b,a];
    if (!computed.has(join)) continue;
    for (const [k,id] of Object.entries(h.vars)) {
      if (id === key && (k === "input" || k.startsWith("input."))) result[k] = words.get(join);
    }
  }
  return result;
}

const control = i => "pc" + i;
const time = i => "time" + i;
const armed = i => "armed" + i;
const declare = (v,type = "Int") => `(declare-const ${v} ${type})\n`;
const assert = test => "(assert " + test + ")\n";

// Initial values may come from an actual caller or durable queue. A
// replay constraint belongs to search alone and never to induction.
function constrain(h,initial,strings) {
  const pins = [];
  for (const [key,value] of Object.entries(initial)) {
    const x = h.vars[key], kind = inputKind(fields(h)[key]);
    requireThat(x && kind === typeof value,"Invalid initial field " + key);
    let literal;
    if (kind === "string") {
      if (!strings.includes(value)) strings.push(value);
      literal = String(strings.indexOf(value));
    } else {
      requireThat(kind === "boolean" || Number.isSafeInteger(value),"Unsafe initial value");
      literal = value < 0 ? "(- "+(-value)+")" : String(value);
    }
    pins.push(assert(eq(at(x,0),literal)));
  }
  return pins.join("");
}

function unroll(model,question,length,dist,options,initial) {
  const { graph, steps, header, registers, before } = model;
  const { plan,nodes,states } = graph;
  const tags = new Map([null,...states.keys()].map((s,i) => [s,i]));
  const finish = tags.size;
  const start = nodes[0].h.vars;
  const actions = [...steps.map(s => ({ node:s.node, step:s, target:false, test:s.guard })),
    ...question.cases.map(c => ({ ...c, target:true, test:goal(question,c) }))];
  const slots = new Map();
  for (const [tag,state] of states) for (const [key,type] of Object.entries(fields(state)))
    slots.set(tag+"/"+key,{ id:"slot"+slots.size+"_", type:sort(type) });
  const slot = (tag,key,i) => slots.get(tag+"/"+key).id+i;
  let body = model.shared, variables = [];
  for (let i=0; i<=length; i++) {
    body += declare(control(i)) + declare(armed(i)) + declare(time(i));
    if (i === length) break;
    for (const {id,type} of slots.values()) body += declare(id+i,type);
    body += at(header.slice(model.shared.length),i);
  }
  const strings = [...plan.strings];
  body += constrain(nodes[0].h,initial,strings);
  function read(id, type, field) {
    variables.push({id,type,field});
  }
  for (let i=0; i<length; i++) {
    // Choice symbols use a fresh suffix above all compiler input indices.
    const choice = "x" + i + "_1000000";
    requireThat(!header.includes("x1000000"), "Reserved selection symbol");
    body += declare(choice);
    read(choice,"number",i + ":choice");
    const arms = [];
    const remaining = length - i;
    for (const [a,action] of actions.entries()) {
      const { node,step,target,test } = action;
      const { h } = node;
      if ((h.from === null) !== (i === 0)) continue;
      if (options.allow && !options.allow(h)) continue;
      const row = options.guide?.[i];
      if (row && (row.edge !== step?.id || target !== (remaining === 1))) continue;
      if (!target && !(dist.get(step.r.to) < remaining)) continue;
      const conditions = [eq(control(i),tags.get(h.from)),eq(choice,a),at(test,i),eq(time(i),at(h.vars.now,i))];
      if (row && options.filter) conditions.push(at(options.filter(row),i));
      if (step && options.through) conditions.push(at(options.through(step),i));
      const timer = plan.timers.find(t => t.state === h.from && t.event === h.event);
      if (i === 0) {
        conditions.push(options.anyStart ? "(>= time0 0)" : "(= time0 0)");
      } else {
        const previous = time(i-1);
        const due = timer ? `(+ ${armed(i)} ${timer.delayMs})` : previous;
        conditions.push(`(<= ${previous} ${time(i)})`);
        if (row?.queuedAt !== undefined) conditions.push(eq(time(i),previous));
        if (row?.timer) {
          const deadline = `(+ ${armed(i)} ${row.timer.delayMs})`;
          if (row.band === 0) {
            conditions.push(`(< ${time(i)} ${deadline})`);
            if (!options.late) conditions.push(eq(time(i),previous));
          } else if (row.band === 1) conditions.push(eq(time(i),deadline));
          else conditions.push(row.offset === undefined && options.late ?
            `(> ${time(i)} ${deadline})` : eq(time(i),`(+ ${deadline} ${row.offset ?? 1})`));
        } else conditions.push(options.late ? `(<= ${due} ${time(i)})` : eq(time(i),due));
        if (timer && h.vars["input.at"]) conditions.push(eq(at(h.vars["input.at"],i),due));
        // A relational suffix keeps both saved records, but a single
        // caller, clock and external input drive the earlier runner.
        for (const [key,v] of Object.entries(step?.parallel ?? {}))
          conditions.push(eq(at(v,i),slot(h.from,key,i)));
        for (const [key,v] of Object.entries(h.vars)) {
          if (isSaved(key)) conditions.push(eq(at(v,i),slot(h.from,key,i)));
          if (isContext(key)) conditions.push(eq(at(v,i),at(start[key],0)));
        }
      }
      if (target) {
        if (options.isolate) conditions.push(at(options.isolate,i));
        conditions.push(eq(control(i+1),finish));
      } else {
        const to = step.r.to;
        conditions.push(eq(control(i+1),tags.get(to)),eq(armed(i+1),step.r.entered ? time(i) : armed(i)));
        for (const key of Object.keys(fields(states.get(to))))
          conditions.push(eq(slot(to,key,i+1),at(step.post[key],i)));
        for (const k of registers)
          conditions.push(eq(at(before[k],i+1),at(step.post[k],i)));
      }
      arms.push(and(conditions));
    }
    if (i) arms.push(and([eq(control(i),finish),eq(control(i+1),finish),eq(choice,actions.length)]));
    body += assert(or(arms));
  }
  body += assert(eq(control(length),finish));
  return { body, variables, actions, strings };
}

function proposal(model, built) {
  const { body, actions, variables } = built;
  const choice = z3(body + "(check-sat)\n");
  if (choice !== "sat") return { status: choice };
  // Freeze the branch sequence before requesting actual inputs. Values
  // of variables from inactive branches can lie outside the wire range.
  const read = (script, vars) => {
    const query = script + "(check-sat)\n(get-value (" + vars.map(v=>v.id).join(" ") + "))\n";
    const answer = z3(query);
    requireThat(answer.startsWith("sat\n"),"Could not reproduce search model");
    return { data:values({ strings:built.strings,variables:vars },answer.slice(4)), digest:hash(query) };
  };
  const selection = read(body,variables).data;
  const selected = [], inputs = [];
  let fixed = body;
  for (const [i,v] of variables.entries()) {
    const id = selection[v.field];
    const action = actions[id];
    requireThat(action,"Missing selected step");
    selected.push(action);
    fixed += assert(eq(v.id,id));
    const h = action.node.h;
    for (const [k,x] of Object.entries(h.vars))
      inputs.push({ id:at(x,i), type:inputKind(fields(h)[k]), field:i+":"+k });
    if (action.target) break;
  }
  const { data,digest } = read(fixed,inputs);
  const steps = selected.map(({node:{h},step},i) => {
    const fields = Object.fromEntries(Object.keys(h.vars).map(k=>[k,data[i+":"+k]]));
    const derived = assemble(model.graph.plan,h,fields);
    const actual = step?.earlier;
    return { from:actual ? actual.h.from : h.from,event:h.event,to:(actual ?? step)?.r.to,
      fields,derived,lateTimers:true };
  });
  return { status:"sat", steps,digest };
}

export function* search(model,question,limits,stats,initial={}) {
  const dist = distances(model.steps,question);
  const shortest = dist.get(null);
  if (!shortest || shortest > limits.steps) return;
  const depths = new Set([shortest]);
  if (limits.shortest && shortest < limits.steps) depths.add(shortest+1);
  for (let d=Math.max(4,shortest*2); d<limits.steps; d*=2) depths.add(d);
  depths.add(limits.steps);
  if (limits.guide && (!limits.guide.length || limits.guide.length > limits.steps)) return;
  for (const depth of limits.guide ? [limits.guide.length] : depths) {
    // Prefer short, on-time witnesses. Widen clocks on the last pass.
    const profiles = limits.guide || depth === limits.steps ? [{},{ anyStart:true, late:true }] : [{}];
    // Try to expose one failed check in isolation. No sibling's
    // success is assumed for a safety proof or for the usual search.
    if (depth === shortest && limits.isolate && !limits.guide && question.point) {
      const {node,index} = question.point;
      const others = node.h.sites.flatMap((s,i)=>i === index || s.safe === null ? [] : [implies(s.when,s.safe)]);
      if (others.length) profiles.unshift({isolate:and(others)});
    }
    for (const options of profiles) {
      if (stats.queries >= limits.queries) return;
      const built = unroll(model,question,depth,dist,{ ...options,allow:limits.allow,guide:limits.guide,filter:limits.filter,through:limits.through },initial);
      stats.queries++;
      const result = proposal(model,built);
      if (result.status === "sat") yield result;
      else if (result.status !== "unsat") stats.inconclusive++;
    }
  }
}
