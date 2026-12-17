// Keep the no-failure comparison separate from the general graph. A
// terminal history may be reachable both with and without interruptions.
import { requireThat, same } from "./load.mjs";

export function handleAnswers(control,{nodes,slots,matched,required,endings},reply) {
  const ordinary = reply.split("::").at(-1);
  const normal = new Set([0]), previous = new Map([[0,null]]);
  for (const at of normal) for (const e of nodes[at].steps) if (e.reply===ordinary) normal.add(e.to);
  const done = i=>control.nodes[nodes[i].at].done;
  const direct = [...normal].filter(done);
  const own = (i,id)=>nodes[i].history.some(h=>h.answer===id && h.closed===id);
  const immediate = slots.flatMap((_,id)=>direct.length && direct.every(i=>own(i,id)) ? [id] : []);
  const lost = immediate.filter(id=>!matched.includes(id));
  // Predecessors in breadth first order give the shortest reply sequence
  // to each terminal history, including the leading retry or crash.
  for (const i of previous.keys()) for (const {to,slot,reply} of nodes[i].steps) {
    if (!previous.has(to)) previous.set(to,{from:i,slot,reply});
  }
  requireThat(previous.size===nodes.length,"Missing handle history");
  const terminal = [...previous.keys()].filter(done);
  requireThat(terminal.length===endings.length && (!direct.length ||
    matched.every(id=>immediate.includes(id))),"Different terminal handle histories");
  const answer = {withoutFailures:{endings:direct.length,matched:immediate},lost};
  if (!terminal.length) return answer;
  // Explain a loss before a general mismatch, especially when the
  // argument is identical on the two sides.
  const priority = lost.length ? lost : required.filter(id=>!matched.includes(id));
  const end = terminal.find(i=>nodes[i].history.some(h=>
    h.answer!==h.closed && (!priority.length || priority.includes(h.closed))));
  if (end===undefined) {
    requireThat(!priority.length,"No explanation for changed handle agreement");
    return answer;
  }
  const path = [];
  let at = end;
  while (at!==0) {
    const {from,slot,reply} = previous.get(at), n = nodes[from];
    const source = n.pending[slot], tag = control.nodes[n.at].tag;
    const edge = {tag,slot,reply,source};
    if (reply===ordinary) {
      const h = nodes[at].history.at(-1);
      requireThat(h.answer===source && same(nodes[at].history.slice(0,-1),n.history),"Different reply source");
      edge.closed = h.closed;
    } else requireThat(same(n.history,nodes[at].history),"Failure changed handle history");
    path.push(edge);
    at = from;
  }
  path.reverse();
  const atStep = path.findIndex(e=>e.closed!==undefined && e.closed!==e.source &&
    (!priority.length || priority.includes(e.closed)));
  requireThat(atStep>=0 && (!lost.length || path.some(e=>e.reply!==ordinary)),"Missing mismatched reply");
  answer.example = {path,atStep,terminal:control.nodes[nodes[end].at].tag,
    scope:"Shortest selected example in the queue model. Slot numbers start at zero. Timing and actual delivery are open."};
  return answer;
}

export function handleLines(c) {
  const g = c?.handles;
  if (g?.status!=="proved" || !g.endings.length) return [];
  const label = i=>c.nodes[0].tag+g.slots[i].slice("saved".length);
  const tags = new Set(g.endings.map(e=>e.tag));
  const end = tags.size===1 ? [...tags][0] : "a terminal state";
  const lines = [];
  if (g.lost.length) {
    const x = g.execution;
    if (x?.status==="replayed") {
      const at = x.trace[x.atStep+1].atMs, event = x.choices[x.atStep].reply;
      lines.push("SQLite, separate run · At "+at+" ms, "+event+" #"+x.attemptId+" for the original "+label(x.source)+
        " closed the original "+label(x.closed)+". This took a failure.");
    }
    const fail = g.example.path.find(e=>e.closed===undefined);
    const id = g.example.path[g.example.atStep].closed;
    lines.push("Queue model · "+end+" requires the original "+label(id)+
      " to close on its own reply in clean runs. "+fail.reply+" can change that.");
  }
  const fields = new Set(g.transfers.flatMap(r=>r.sends.map(s=>s.field)));
  const field = fields.size===1 ? [...fields][0] : "field";
  for (const i of g.matched) lines.push("Even with retries, every fresh run reaching "+end+
    " closes the original "+label(i)+" on a reply to a request using its "+field+".");
  if (g.example) {
    const {path,atStep,terminal} = g.example, edge = path[atStep];
    lines.push("Queue model · "+edge.reply+" for a request from "+label(edge.source)+" closes "+
      label(edge.closed)+" on the way to "+terminal+". Names refer to launch.");
  }
  return lines;
}
