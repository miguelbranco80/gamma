// Require every marked transition in both directions. Expected positions
// come from the control graph's explicit survivor order. The TLA+ side
// only knows the count, the answering position and the handler rules.
import { requireThat, same } from "./load.mjs";

const columns = ["pc","pending","watch","slot","reply","entry","turn","served"];
const positions = n=>Array.from({length:n+1},(_,i)=>i);
const key = s=>columns.map(k=>s[k]).join(",");

function snapshot(raw) {
  const state = {};
  for (const line of raw.split(/\r?\n/)) {
    const field = /^\/\\ (\w+) = (\d+)$/.exec(line);
    requireThat(field && columns.includes(field[1]) && !Object.hasOwn(state,field[1]),
      "Unexpected batch variable");
    state[field[1]] = Number(field[2]);
  }
  requireThat(columns.every(k=>Number.isSafeInteger(state[k])),"Incomplete batch marking");
  return state;
}

function markings({nodes,tags}) {
  const names = [...new Set(nodes.map(n=>n.tag))];
  const image = n=>({pc:names.indexOf(n.tag)+1,pending:n.pending});
  const first = positions(nodes[0].pending).map(watch=>
    key({...image(nodes[0]),watch,slot:0,reply:0,entry:0,turn:0,served:0}));
  // Audit the service predicate too. Otherwise requiring a head reply
  // even when entry retires the entire queue could silently strengthen WF.
  const any = !nodes.some(n=>n.steps.some(e=>e.slot>0 && !e.entered && e.sends>0));
  function step(s,expect) {
    const n = nodes.find(n=>n.tag===names[s.pc-1] && n.pending===s.pending);
    requireThat(n && s.watch<=n.pending,"Unknown queue size or position");
    if (n.done) expect(key(s));
    for (const e of n.steps) {
      const next = nodes[e.to];
      const marks = s.watch ? [e.keep.indexOf(s.watch-1)+1] : positions(next.pending);
      for (const watch of marks) expect(key({...image(next),watch,slot:e.slot+1,
        reply:tags.indexOf(e.reply)+1,entry:Number(e.entered),turn:1-s.turn,
        served:Number(any || !e.keep.includes(0))}));
    }
    return n;
  }
  return {first,step};
}

export function idleTrace(control,log) {
  const {first,step} = markings(control);
  const frames = log.split(/^State \d+: .*\r?\n/m).slice(1).map(x=>snapshot(x.split(/\r?\n\r?\n/)[0]));
  const choices = new Set(first);
  let n;
  for (const s of frames) {
    requireThat(choices.has(key(s)),"Unreproducible batch deadlock step");
    choices.clear();
    n = step(s,k=>choices.add(k));
  }
  const node = control.nodes.indexOf(n);
  requireThat(control.idle.includes(node) && !n.done && !n.pending,"Unexpected batch deadlock");
  return {node,tag:n.tag,prefix:frames.slice(1).map(s=>({slot:s.slot-1,reply:control.tags[s.reply-1]}))};
}

export function auditAttempts(control,dot,states,generated) {
  const {nodes} = control;
  const vertices = new Map(), ids = new Map(), roots = new Set(), edges = [];
  requireThat(dot.startsWith("strict digraph DiskGraph {") && dot.trimEnd().endsWith("}"),"Incomplete batch DOT");
  for (const line of dot.split(/\r?\n/)) {
    if (!/^-?\d/.test(line)) {
      requireThat(!line.includes(" -> ") && !line.includes("[label="),"Unrecognized batch DOT record");
      continue;
    }
    const edge = /^(-?\d+) -> (-?\d+) \[label="Next",/.exec(line);
    if (edge) { edges.push(edge.slice(1)); continue; }
    const node = /^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/.exec(line);
    requireThat(node && !ids.has(node[1]),"Malformed batch DOT");
    const s = snapshot(JSON.parse(node[2])), k = key(s);
    requireThat(!vertices.has(k),"Duplicate marked state");
    vertices.set(k,{s,out:new Set()});
    ids.set(node[1],k); // Fingerprints can exceed the safe JS integer range.
    if (line.includes("style = filled")) roots.add(k);
  }
  requireThat(vertices.size===states && edges.length+roots.size===generated,
    "Batch graph size disagrees with TLC");
  for (const [a,b] of edges) {
    const from=vertices.get(ids.get(a)), to=ids.get(b);
    requireThat(from && to && !from.out.has(to),"Dangling or duplicate batch transition");
    from.out.add(to);
  }

  const {first,step} = markings(control);
  const reached = new Set(first), projected = new Set();
  requireThat(same(reached,roots),"Different initial batch markings");
  for (const k of reached) {
    const {s,out} = vertices.get(k);
    const n = step(s,next=>{
      requireThat(out.delete(next),"Missing marked step "+k+" to "+next);
      reached.add(next);
    });
    projected.add(n);
    requireThat(!out.size,"Unexpected marked step from "+k);
  }
  requireThat(reached.size===states && projected.size===nodes.length,"Disconnected batch graph");
  return {initial:first.length,states,transitions:edges.length,nodes:projected.size,choices:control.edges};
}
