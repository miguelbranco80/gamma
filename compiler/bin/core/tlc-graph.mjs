// Read the *actual* labelled graph. A state count alone cannot detect a
// renamed callback, a lost transition or a changed initial configuration.
import { requireThat,same } from "../model/load.mjs";
import { describeState,key } from "./schedule.mjs";
import { validateCycle } from "./fair.mjs";

function identify(g,label) {
  const fields = {};
  const names = g.variables ?? ["pc","work","online","last","band","inbox"];
  const encode = g.key ?? key;
  const vars = label.trim().split("/\\").map(v=>v.trim()).filter(Boolean);
  requireThat(vars.length === names.length,"Incomplete TLC state");
  for (const line of vars) {
    const m = /^(\w+) = (\d+|TRUE|FALSE|<<[\d,\s]*>>)$/.exec(line);
    requireThat(m && names.includes(m[1]) && !Object.hasOwn(fields,m[1]),"Unexpected TLC field");
    const value = m[2];
    fields[m[1]] = value.startsWith("<<") ? JSON.parse("["+value.slice(2,-2)+"]") :
      value === "TRUE" ? true : value === "FALSE" ? false : Number(value);
  }
  const index = g.seen.get(encode(fields));
  requireThat(index !== undefined,"TLC reached a different state "+encode(fields));
  return index;
}

export function compareGraph(g,dot) {
  const nodes = new Map(), starts = new Set(), arcs = [];
  for (const line of dot.split(/\r?\n/)) {
    const vertex = /^(-?\d+) \[label="([^"]+)"/.exec(line);
    if (vertex) {
      const [,id,label] = vertex;
      const index = identify(g,label.replaceAll("\\n","\n").replaceAll("\\\\","\\"));
      requireThat(!nodes.has(id),"Repeated TLC node");
      nodes.set(id,index);
      if (line.includes("style = filled")) starts.add(index);
      continue;
    }
    const arc = /^(-?\d+) -> (-?\d+) \[label="([^"]+)"/.exec(line);
    if (arc) arcs.push(arc.slice(1));
    else requireThat(!/^\s*-?\d/.test(line),"Unrecognized TLC graph row");
  }
  requireThat(nodes.size === g.states.length && new Set(nodes.values()).size === nodes.size &&
    same(starts,g.starts),"Different reachable or initial states");
  // One labelled edge can have several derivations. For example,
  // different worker rows can both be declined without changing the
  // queue. Check the exact multiplicities emitted by TLC, including
  // a second occurrence of an otherwise identical publication.
  const expected = new Map();
  for (const [i,edges] of g.edges.entries()) for (const e of edges) {
    const key = [i,e.to,e.action].join("/");
    requireThat(!expected.has(key),"Repeated edge without a multiplicity "+key);
    expected.set(key,e.multiplicity ?? 1);
  }
  const edges = expected.size;
  for (const [src,dest,name] of arcs) {
    const edge = [nodes.get(src),nodes.get(dest),name].join("/");
    const remaining = expected.get(edge);
    requireThat(remaining,"Unexpected TLC action "+edge);
    if (remaining === 1) expected.delete(edge);
    else expected.set(edge,remaining-1);
  }
  requireThat(!expected.size,"Missing TLC action "+expected.keys().next().value);
  return {initial:starts.size,nodes:nodes.size,edges,...(edges !== arcs.length && {derivations:arcs.length})};
}

function action(text) {
  const m = /^<(\w+(?:\(\d+\))?) line \d+, col \d+ to line \d+, col \d+ of module Core>$/.exec(text);
  requireThat(m,"Unknown counterexample action "+text);
  return m[1];
}

export function counterexample(g,property,log) {
  const ids = [], actions = [], lines = log.split(/\r?\n/);
  let loop;
  for (let i=0;i<lines.length;i++) {
    const state = /^State (\d+): (.*)$/.exec(lines[i]);
    const back = /^Back to state (\d+): (.*)$/.exec(lines[i]);
    if (!state && !back) continue;
    requireThat(loop === undefined,"Trailing counterexample state");
    if (back) {
      loop = Number(back[1])-1;
      actions.push(action(back[2]));
      continue;
    }
    requireThat(Number(state[1]) === ids.length+1,"Missing counterexample state");
    if (state[2] === "Stuttering") {
      loop = ids.length-1;
      actions.push("Next");
      continue;
    }
    if (ids.length) actions.push(action(state[2]));
    else requireThat(state[2] === "<Initial predicate>","Missing initial state");
    const body = [];
    while (lines[i+1]?.trim()) body.push(lines[++i]);
    ids.push(identify(g,body.join("\n")));
  }
  validateCycle(g,property,ids,loop,actions);
  return {loop,trace:ids.map((id,i)=>({vertex:id,...(g.describe ?? describeState)(g,id,actions[i]),next:actions[i]}))};
}
