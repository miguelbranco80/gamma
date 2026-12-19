// Independent finite scheduler for cross-checking TLC. The executable
// runner is a separate oracle. Here active operations come from *cells*.
// TLA+ instead computes surviving work from the input and issue sites.
import { requireThat,same } from "../model/load.mjs";
import { cell } from "./finite.mjs";

export const key = ({pc,work,band,online,last})=>JSON.stringify([pc,work,band,online,last]);
const idle = 0, pending = 1, reserved = 2, sent = 3, abandoned = 4;
export const abandonedAt = (s,i)=>s.work[i] === abandoned;

export function schedule(table,{ordered=false}={}) {
  const {shape,moves} = table;
  const cells = [null,...table.states.map((_,i)=>cell(table,i+1))];
  const slots = shape.operations.flatMap(o=>Array.from({length:shape.capacities[o.operation]},
    (_,i)=>({...o,ordinal:i+1})));
  const operations = slots.map(s=>s.operation);
  const labels = slots.map(({operation,ordinal})=>operation+
    (shape.capacities[operation] > 1 ? "["+ordinal+"]" : ""));
  const events = new Map();
  for (const {operation,tags} of shape.operations)
    for (const tag of tags) events.set(operation+"::"+tag,{operation,tag});
  const decisions = Array.from({length:cells.length},()=>[]);
  for (const [i,m] of moves.entries()) {
    if (m.marks.some(k=>k.startsWith("bad/") && shape.vetoes.includes(k.slice(4)))) continue;
    decisions[m.from].push({m,index:i+1});
  }
  const states = [], seen = new Map(), starts = new Set(), edges = [];
  function intern(s) {
    const id = key(s);
    if (!seen.has(id)) {
      requireThat(states.length < 30000,"Schedule state budget exceeded");
      seen.set(id,states.length);
      states.push(s);
      edges.push([]);
    }
    return seen.get(id);
  }
  function commit(s,{m,index},settled) {
    // Keep the position of each surviving sibling across stays. A
    // newly published request takes the first free slot of its kind.
    const work = operations.map((_,i)=>s && !m.entered && i !== settled ? s.work[i] : idle);
    if (shape.local) {
      const was = !!s && cells[s.pc].waiting;
      const answered = shape.local.tags.some(t=>m.event === shape.local.operation+"::"+t);
      const posted = m.marks.filter(k=>k.startsWith("post/")).length;
      requireThat(Number(was)+posted-Number(answered) === Number(cells[m.to].waiting) &&
        (!answered || was) && (!posted || m.entered),"Wrong local balance at "+m.edge);
    }
    const remaining = [...cells[m.to].calls];
    for (const [i,w] of work.entries()) if (w) {
      const at = remaining.indexOf(operations[i]);
      requireThat(at >= 0,"Lost a live sibling at "+m.edge);
      remaining.splice(at,1);
    }
    const fresh = [];
    for (const op of remaining) {
      const slot = operations.findIndex((kind,i)=>op === kind && !work[i]);
      requireThat(slot >= 0,"No free slot for "+op);
      work[slot] = pending;
      fresh.push(op);
    }
    const issued = m.marks.flatMap(k=>k.startsWith("send/") ? [k.split("/").at(-1)] : []);
    requireThat(same(issued.sort(),fresh.sort()),"Wrong active calls at "+m.edge);
    return {pc:m.to,work,band:m.entered || !cells[m.to].armed ? 0 : s.band,
      online:true,last:[index,s?.band ?? 0]};
  }
  for (const init of decisions[0]) starts.add(intern(commit(null,init)));
  requireThat(starts.size,"Missing starting states");
  let count = 0;
  for (const [from,s] of states.entries()) {
    const {work,band,online,pc} = s;
    const here = cells[pc], due = here.armed && band > 0;
    const recovered = !work.includes(abandoned);
    function add(action,next) {
      const to = intern({...s,last:[0,0],...next});
      edges[from].push({action,to});
      requireThat(++count < 300000,"Schedule edge budget exceeded");
    }
    add("Next",s); // explicit stuttering
    if (here.armed && band < 2) add("Tick",{band:band+1});
    if (!ordered && here.armed && band > 0) add("Regress",{band:band-1});
    if (!online) {
      add("Reopen",{online:true});
      continue;
    }
    if (!here.terminal) add("Crash",{online:false,work:work.map(w=>[reserved,sent].includes(w) ? abandoned : w)});
    if (recovered && !due && work.includes(pending)) add("Claim",{work:work.map(w=>w === pending ? reserved : w)});
    for (const [i,w] of work.entries()) {
      if (w === abandoned && slots[i].mode === "read")
        add(`Reclaim(${i+1})`,{work:work.with(i,pending)});
      if (w === reserved) add(`Handoff(${i+1})`,{work:work.with(i,sent)});
    }
    for (const choice of decisions[pc]) {
      const {event} = choice.m;
      const reply = events.get(event);
      let action = "Caller";
      if (reply) {
        const {operation,tag} = reply;
        for (const [i,slot] of slots.entries()) {
          if (slot.operation !== operation) continue;
          const ok = work[i] === sent && tag !== "Expired" ||
            work[i] === reserved && tag === "Expired" ||
            work[i] === abandoned && slot.mode === "write" && tag === "UncertainCrash";
          if (ok) add(`Settle(${i+1})`,commit(s,choice,i));
        }
        continue;
      } else if (shape.local?.tags.some(t=>event === shape.local.operation+"::"+t)) {
        if (!here.waiting) continue;
        action = "Answer";
      } else if (shape.timers.some(t=>t.event === event && t.state === here.tag)) {
        if (!due || !recovered) continue;
        action = "Alarm";
      }
      add(action,commit(s,choice));
    }
  }
  return {table,cells,operations,labels,states,seen,starts,edges,count,ordered};
}

export function describeState(g,index) {
  const s = g.states[index], c = g.cells[s.pc];
  const m = g.table.moves[s.last[0]-1];
  const calls = Object.fromEntries(s.work.flatMap((w,i)=>w ?
    [[g.labels[i],["idle","pending","reserved","handed","abandoned"][w]]] : []));
  return {state:c.tag,calls,online:s.online,tickets:c.tickets,counts:c.counts,...(c.waiting && {waiting:g.table.shape.local.operation}),
    ...(c.armed && {timer:["before","due","after"][s.band]}),
    ...(m && {event:m.event ?? "init",line:m.line,edge:m.edge,at:s.last[1]})};
}
