// Independent finite scheduler for cross-checking TLC. The executable
// runner is a separate oracle. Here active operations come from *cells*.
// TLA+ instead computes surviving work from the input and issue sites.
import { requireThat,same } from "../model/load.mjs";
import { cell } from "./finite.mjs";

export const key = ({pc,work,band,online,last})=>JSON.stringify([pc,work,band,online,last]);
const idle = 0, pending = 1, reserved = 2, sent = 3, abandoned = 4;

export function schedule(table,{ordered=false}={}) {
  const {shape,moves} = table;
  const cells = [null,...table.states.map((_,i)=>cell(table,i+1))];
  const operations = shape.operations.map(o=>o.operation);
  const events = new Map();
  for (const [i,{operation,tags}] of shape.operations.entries())
    for (const tag of tags) events.set(operation+"::"+tag,{i,tag});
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
  function commit(s,{m,index}) {
    const active = cells[m.to].calls, input = events.get(m.event);
    const fresh = [];
    const work = operations.map((op,i)=>{
      if (!active.includes(op)) return idle;
      if (s && !m.entered && input?.i !== i && s.work[i]) return s.work[i];
      fresh.push(op);
      return pending;
    });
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
      if (w === abandoned && shape.operations[i].mode === "read")
        add(`Reclaim(${i+1})`,{work:work.with(i,pending)});
      if (w === reserved) add(`Handoff(${i+1})`,{work:work.with(i,sent)});
    }
    for (const choice of decisions[pc]) {
      const {event} = choice.m;
      const reply = events.get(event);
      let action = "Caller";
      if (reply) {
        const {i,tag} = reply;
        const ok = work[i] === sent && tag !== "Expired" ||
          work[i] === reserved && tag === "Expired" ||
          work[i] === abandoned && shape.operations[i].mode === "write" && tag === "UncertainCrash";
        if (!ok) continue;
        action = `Settle(${i+1})`;
      } else if (shape.timers.some(t=>t.event === event && t.state === here.tag)) {
        if (!due || !recovered) continue;
        action = "Alarm";
      }
      add(action,commit(s,choice));
    }
  }
  return {table,cells,operations,states,seen,starts,edges,count};
}

export function describeState(g,index) {
  const s = g.states[index], c = g.cells[s.pc];
  const m = g.table.moves[s.last[0]-1];
  const calls = Object.fromEntries(s.work.flatMap((w,i)=>w ?
    [[g.operations[i],["idle","pending","reserved","handed","abandoned"][w]]] : []));
  return {state:c.tag,calls,online:s.online,tickets:c.tickets,counts:c.counts,
    ...(c.armed && {timer:["before","due","after"][s.band]}),
    ...(m && {event:m.event ?? "init",line:m.line,edge:m.edge,at:s.last[1]})};
}
