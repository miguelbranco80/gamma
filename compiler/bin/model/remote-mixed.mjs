// Keep every route of each caller, even when some guards are impossible.
// To compare calls in arrival order we need one visit per item. A deferred
// prefix followed by an entry could require another pass over that prefix.
import {checkEarly as check} from "./early-input-run.mjs";
import {requireThat} from "./load.mjs";

export function mixedInventory(plan,p,fifo) {
  const {source,terminalTags}=p.machine;
  const rows=[];
  for (const tag of new Set(fifo.closure.flatMap(x=>x.states))) {
    if (terminalTags.has(tag)) { rows.push({tag,terminal:true}); continue; }
    const state=source.states[tag];
    const actions=fifo.possible.map(event=>{
      const h=plan.handlers.find(k=>k.from===tag && k.event===event);
      if (!h) {
        requireThat(!Object.hasOwn(state.on,event),"Missing buffered handler");
        return {event,action:state.defer.includes(event)?"defer":"ignore"};
      }
      requireThat(h.line===state.on[event] && !h.ambient.cancel,"Unsupported buffered handler");
      return {event,action:"handle",routes:h.routes.map(({to,entered})=>({to,entered}))};
    });
    requireThat(!actions.some(x=>x.action==="defer") ||
      !actions.some(x=>x.routes?.some(r=>r.entered)),"An earlier deferred input can be retried after entry");
    rows.push({tag,actions});
  }
  return rows;
}

function action(mixed,tag,event) {
  const state=mixed.find(x=>x.tag===tag);
  if (state.terminal) return;
  const cell=state.actions.find(x=>x.event===event);
  check(cell,"Missing mixed FIFO cell");
  return cell;
}

// Enumerate every ordered pair including repeats. Missing an overapproximated
// destination leaves the row open. It does not make the route unreachable.
export function mixedPairs(fifo,cell) {
  const {possible,mixed}=fifo;
  return possible.flatMap(a=>possible.map(b=>{
    const order=[a,b];
    let tags=[cell.to];
    if (cell.entered) for (const event of order) {
      tags=[...new Set(tags.flatMap(tag=>
        action(mixed,tag,event)?.routes?.map(r=>r.to)??[tag]))];
    }
    return {order,tags};
  }));
}

export function checkMixed(fifo,cell,trial) {
  const {batch:{before,order},state,terminal}=trial;
  let tag=cell.to, seen=0;
  if (cell.entered) for (const input of before) {
    const cell=action(fifo.mixed,tag,input.kind);
    if (!cell) break;
    const d=order[++seen];
    check(d && d.deferred===(cell.action==="defer") &&
      !!d.ignored===(cell.action==="ignore"),"Different buffered disposition");
    if (cell.routes) {
      check(cell.routes.some(r=>r.to===d.next.tag && r.entered===d.entered),"Unlisted caller exit");
      tag=d.next.tag;
    } else {
      check(!d.entered && !d.queued.length && (!d.ignored || d.next.tag===tag),
        "Ignored or deferred input entered or queued work");
    }
  }
  check(order.length===seen+1 && state.tag===tag && terminal===!!fifo.mixed.find(x=>x.tag===tag).terminal,
    "Incomplete mixed FIFO replay");
}
