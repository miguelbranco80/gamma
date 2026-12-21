// The local protocol assigns one immutable subject and an optional
// successor. The worker can edit its state but cannot edit this prefix.
// This models values. The store owns the (caller, attempt) routes.
import { and,or } from "../model/induction-logic.mjs";
import { option as optional,requireThat,same,wireKey } from "../model/load.mjs";
import { active,choose,eq,fields,implies,not } from "./graph.mjs";
import { declaration,guards,project } from "./exchange.mjs";
import { collect } from "./observe.mjs";

export const occupied = "@batch/live", second = "@batch/second";
const first = "@batch/head", next = "@batch/tail";
const option = suffix => ".#Some"+suffix;
const some = ".#isSome";

// Only the cursor and visible head change on a local answer. A full
// product keeps inactive payload slots for the next step. A source
// projection can omit them without ever relating their contents.
export function advancePrefix(prefix,when,{head,tail,columns}) {
  requireThat(prefix[tail] && (head===undefined || prefix[head]),"Missing queue cursor");
  const after = { [tail]:choose(when,"false",prefix[tail]) };
  if (head!==undefined) after[head]=choose(when,prefix[tail],prefix[head]);
  for (const [target,source] of columns) {
    requireThat(prefix[target] && prefix[source] && !Object.hasOwn(after,target),"Missing or repeated queue field");
    after[target]=choose(when,prefix[source],prefix[target]);
  }
  return after;
}

function members(shape,prefix) {
  return Object.keys(shape).filter(k=>k === prefix || k.startsWith(prefix+"."))
    .map(k=>k.slice(prefix.length)).sort();
}

function layout(graph,port) {
  const launch = fields(graph.nodes[0].h);
  const names = members(launch,"init.head");
  const type = suffix=>launch["init.head"+suffix];
  const request = port.predicate?.inputs.filter(v=>v.field.startsWith("request."));
  const shape = project(launch,"init.head","request."+port.port.request);
  requireThat(request?.length && same(Object.keys(shape).sort(),request.map(v=>v.field).sort()) &&
    names.every(k=>launch["init.tail"+option(k)] === type(k)) && launch["init.tail"+some] === "Bool",
    port.reason ?? "Incomplete local request projection");
  const registers = { [occupied]:{type:"Bool"},[second]:{type:"Bool"} };
  for (const k of names) for (const key of [first,next]) registers[key+k] = { type:type(k) };
  // Discover possible carriers by complete typed record shape. A matching
  // layout proposes an equality. Only the transition proof may retain it.
  function positions(state) {
    const shape = fields(state);
    function roots(prefixes) {
      const [name] = prefixes;
      return Object.keys(shape).filter(f=>f.endsWith(name))
        .map(f=>f.slice(0,f.length-name.length))
        .filter(root=>root && !root.includes("#") && prefixes.every((suffix,i)=>
          shape[root+suffix] === type(names[i])));
    }
    return {
      heads:roots(names),
      tails:roots(names.map(option)).filter(root=>shape[root+some] === "Bool")
    };
  }
  function equals(left,a,right,b) {
    return and(names.map(s=>implies(active(left,a+s),eq(left[a+s],right[b+s]))));
  }
  function aligned(state) {
    const {heads,tails} = positions(state);
    const tests = [];
    for (const a of heads)
      tests.push({name:"head at "+a,test:v=>implies(v[occupied],equals(v,first,v,a))});
    for (const b of tails)
      tests.push({name:"tail at "+b,test:v=>and([eq(v[second],v[b+some]),
        implies(v[second],equals(v,next,v,b+option("")))])});
    return tests;
  }
  function facts(state) {
    return [...aligned(state),...[occupied,second].flatMap(a=>[true,false].map(b=>({a,op:"==",b})))];
  }
  function cursor(state,updates,after) {
    if (state.terminal) return "true";
    const {heads,tails} = positions(state);
    if (heads.length !== 1 || tails.length !== 1) return null;
    const all = { ...updates,...after };
    return and(aligned(state).map(g=>g.test(all)));
  }
  function assigned(init) {
    const q = {[occupied]:"true",[second]:init["init.tail"+some]};
    for (const k of names) {
      q[first+k] = init["init.head"+k];
      q[next+k] = init["init.tail"+option(k)];
    }
    return q;
  }
  const cursorLayout = {head:occupied,tail:second,columns:names.map(k=>[first+k,next+k])};
  function advance(q,when) {
    return {...q,...advancePrefix(q,when,cursorLayout)};
  }
  function matches(q,subject) {
    return names.every(k=>subject["subject"+k]) ? equals(q,first,subject,"subject") : null;
  }
  return { registers,facts,assigned,advance,matches,cursor,positions };
}

function link(graph,caller) {
  const ports = graph.plan.replySchema.operations.filter(o=>o.mode === "local");
  requireThat(!graph.plan.exchanges.task && ports.length === 1,"Expected a worker with one local port");
  const [{operation}] = ports;
  const e = declaration(graph.plan,operation);
  requireThat(e.port,e.portError ?? "Expected a local protocol");
  if (caller) {
    const other = declaration(caller.plan,operation);
    const {subject,reply,answer} = e.port;
    requireThat(caller.plan.exchanges.task && other.port?.subject === subject &&
      other.port?.reply === reply && other.port?.answer === answer,"Different local protocols");
    return { e,returning:declaration(caller.plan,operation,reply) };
  }
  return { e };
}

export function batch(graph,caller) {
  const {plan,states} = graph;
  const {e,returning} = link(graph,caller), operation = e.operation;
  const exchange = layout(graph,e);
  const answer = returning ? guards(returning,"caller") : undefined;
  const local = [e,declaration(plan,operation,e.port.reply)].map(entry=>guards(entry,"worker"));
  const queues = new Map();
  for (const entry of plan.exchanges.entries) if (!entry.reply && entry.predicate?.queue) {
    requireThat(entry.predicate.queue === operation,"Conflicting assigned queue");
    queues.set(entry.operation,guards(entry,"queue"));
  }
  const descriptions = [
    ["capacity","at most one local answer in a decision"],
    ["subject","reply names the original outstanding subject"],
    ["complete","completion agrees with remaining tickets"],
    ["cursor","saved subjects match the remaining prefix"],
    ["reply","can propose a reply","some"]
  ].map(([key,label,quantifier="every"])=>({id:"batch/"+key,label,quantifier,kind:"batch",operation}));
  descriptions.push(...answer?.descriptions ?? [],...[...local,...queues.values()].flatMap(g=>g.descriptions));

  function initial(h,pre) {
    return h.from === null ? exchange.assigned(pre) :
      Object.fromEntries(Object.keys(exchange.registers).map(k=>[k,pre[k]]));
  }
  // All issues in one atomic reply see the remaining prefix. Losing
  // the head ends the previous comparison even on a step with no send.
  function segment({h,r},pre) {
    let q = initial(h,pre);
    for (const when of r.localReplies) q = exchange.advance(q,when);
    return {reset:or(r.localReplies),active:q[occupied]};
  }
  function move({h,r},pre,fresh,post) {
    const observations = [];
    const record = (key,good,when="true")=>observations.push({id:"batch/"+key,good,when});
    let prefix = initial(h,pre);
    requireThat((r.localAnswers?.length ?? 0) === r.localReplies.length,"Missing local answer terms");
    let previous = "false";
    for (const [i,when] of r.localReplies.entries()) {
      const a = r.localAnswers[i];
      requireThat(a.operation === operation,"Unexpected reply destination");
      record("capacity",not(previous),when);
      previous = or([previous,when]);
      record("reply","true",when);
      const equal = exchange.matches(prefix,a.subject);
      record("subject",equal && and([prefix[occupied],equal]),when);
      const own = { ...project(pre,"start","context"),
        ...project(a.subject,"subject","request."+e.port.request),...project(a.answer,"answer","reply.value") };
      for (const g of local) if (g.descriptions.length)
        observations.push(...g.check(when,own,plan.strings,fresh));
      if (answer) {
        // Universally quantify the caller context. Its admission is only
        // a premise for this question about an already queued subject.
        const operands = {
          ...project(prefix,first,"request."+returning.port.request),
          ...project(a.answer,"answer","reply.value")
        };
        observations.push(...answer.check(when,operands,plan.strings,fresh,prefix[occupied]));
      }
      prefix = exchange.advance(prefix,when);
    }
    const state = states.get(r.to);
    record("complete",state.terminal ? not(prefix[occupied]) : prefix[occupied]);
    record("cursor",exchange.cursor(state,post,prefix));
    // The runner advances the prefix for every proposed command in the
    // same transaction, even if the send precedes the reply in source.
    for (const s of r.sends) {
      const g = queues.get(s.operation);
      if (!g) continue;
      const values = { ...project(pre,"start","context"),...project(s.fields,"sent","request"),
        ...project(prefix,first,"queue.head"),...project(prefix,next,"queue.tail.#Some"),
        ["queue.tail"+some]:prefix[second] };
      observations.push(...g.check(s.when,values,plan.strings,fresh,prefix[occupied]));
    }
    return {updates:prefix,observations};
  }
  return {registers:exchange.registers,facts:exchange.facts,move,segment,
    questions:model=>collect(model,descriptions)};
}

// Use the discovered locations only. Compare the full persisted JSON
// with rows read through a different connection, without SMT operands.
export function savedPrefix(graph,state,subjects) {
  const s = graph.states.get(state.tag);
  if (s.terminal) return subjects.length === 0;
  const {e} = link(graph);
  const {heads,tails} = layout(graph,e).positions(s);
  if (heads.length !== 1 || tails.length !== 1) return;
  const read = path=>path.split(".").slice(1).reduce((value,name)=>value?.[wireKey(name)],state.value);
  return subjects.length > 0 && same(read(heads[0]),subjects[0]) && same(read(tails[0]),optional(subjects[1]));
}
