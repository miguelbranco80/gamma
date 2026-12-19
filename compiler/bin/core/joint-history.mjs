// Intersect a reopened store history with the joint schedule, advancing
// one set of positions rather than starting over at each observation.
// These paired runs use one assignment, no host crash during a
// pump and at most one decision per external settlement.
import { option,requireThat,same } from "../model/load.mjs";
import { matchHistory,visible } from "./history.mjs";

const waiting = t=>!Object.hasOwn(t,"answer");
const pending = tickets=>tickets.filter(waiting);
const assigned = tickets=>pending(tickets).filter(t=>t.batch !== null);
const withoutBatch = ({batch,...t})=>t;

function checkReceipt(cut,head) {
  const {proposed,accepted,resumed,route,tickets} = cut;
  requireThat(head && same(route,head.route) && same(resumed?.route,route),"Wrong publication route");
  const record = tickets.find(t=>same(t.route,route));
  requireThat(record && !waiting(record) && same(proposed,{subject:head.subject,value:record.answer}) &&
    same(accepted,{subject:head.subject,answer:record.answer,ok:true}) &&
    same(resumed.delivered,record.answer),"Inconsistent receipt at publication");
}

function rows(unit,endpoint,run,actor,work) {
  const result = matchHistory(unit,endpoint.g,run);
  requireThat(result.status === "matched",result.reason ?? "No endpoint history");
  const recorded = run.transport.work;
  const owner = actor ? run.id : run.history[0].input.init.batch;
  requireThat(owner === run.transport.id,"Different participant for the worker actions");
  requireThat(result.work.length === recorded.length,"Unexpected restart inside a paired pump");
  for (const [i,step] of result.work.entries()) {
    const {order,revisions} = recorded[i];
    requireThat(Number.isSafeInteger(order) && order > (recorded[i-1]?.order ?? -1),
      "Endpoint and shared action order disagree");
    work.push({order,revisions,actor,...step});
  }
  return result.rows;
}

export function matchLinked(task,worker,g,run) {
  let cut = 0, decisions = 0, publications = 0, rollbacks = 0;
  const stats = {checked:0};
  let positions = new Map([...g.starts].map(v=>[v,[]]));
  const labels = new Map(g.labels.slice(1).map(l=>[l.name,l]));
  const actors = new Map(), versions = new Map(), work = [];
  let cursor = 0;
  function move(test,commit,reason) {
    const next = new Map();
    for (const {from,path,edge:e} of visible(g,positions,stats,name=>labels.get(name)?.action)) {
      if (!e.decline && test(e,from)) next.set(e.to,commit ? [...path,{from,action:e.action,to:e.to}] : path);
    }
    requireThat(!stats.open,"Joint history budget exceeded");
    requireThat(next.size,reason);
    positions = next;
  }
  function increment(actor) {
    const id = actors.get(actor);
    requireThat(id !== undefined,"Unknown participant");
    versions.set(id,(versions.get(id) ?? 0)+1);
  }

  // A worker commit and the associated caller resumption are one
  // publication. No adapter may see just one of these two revisions.
  function advance(task,row,resume) {
    const ok = e=>task === e.task && row === e.row && resume === e.resume;
    move(e=>e.row && (ok(e) || e.alternatives?.some(ok)),true,"No joint transition for the observed decisions");
    decisions += resume ? 2 : 1;
    increment(resume ? 0 : task ?? 0);
    if (resume) increment(task);
    while (cursor < work.length) {
      const {actor,action,after,revisions,band} = work[cursor];
      if (revisions.length !== versions.size || revisions.some(([id,v])=>versions.get(id) !== v)) break;
      requireThat(versions.get(actors.get(actor)) === after,"Different participant revision");
      move((e,from)=>{
        const label = labels.get(e.action);
        if (e.row || label?.actor !== actor || label.action !== action) return false;
        const s = g.states[from];
        const at = actor ? s.tasks[actor-1] : s.worker;
        const endpoint = actor ? g.task : g.writer;
        return band === undefined || endpoint.g.states[at-1]?.band === band;
      },false,"No joint transition for recorded "+action);
      cursor++;
    }
  }

  try {
    const {callers,queue,observed} = run;
    requireThat(run.reopened && callers.length >= run.size && run.size >= 1 && callers.length <= 2 &&
      queue[0]?.phase === "open" && !queue[0].tickets.length && queue.at(-1).phase === "reopen",
      "Incomplete paired history");
    const ids = callers.map(c=>c.id), offsets = callers.map(()=>0);
    const addresses = run.addresses ?? ids.map((_,i)=>i+1);
    requireThat(new Set(ids).size === ids.length && addresses.length === ids.length &&
      new Set(addresses).size === ids.length && addresses.every(n=>n === 1 || n === 2),"Invalid caller addresses");
    actors.set(0,observed.transport.id);
    for (const [i,id] of ids.entries()) actors.set(addresses[i],id);
    requireThat(new Set(actors.values()).size === actors.size,"Duplicate participant");
    const tasks = callers.map((r,i)=>rows(task,g.task,r,addresses[i],work));
    const batch = rows(worker,g.writer,observed,0,work);
    work.sort((a,b)=>a.order-b.order);
    for (const [i,s] of work.entries()) {
      requireThat(s.order === i && Array.isArray(s.revisions) &&
        new Set(s.revisions.map(([id])=>id)).size === s.revisions.length,"Incomplete shared worker order");
    }
    let admitted = 0, w = 0, lastTime;
    function sample(input) {
      if (g.task.g.ordered && lastTime !== undefined)
        requireThat(lastTime <= input.atMs,"Clock regressed between endpoints");
      lastTime = input.atMs;
    }
    for (cut=1;cut<queue.length;cut++) {
      const step = queue[cut], {phase,tickets} = step, before = queue[cut-1].tickets;
      if (step.actor !== undefined) {
        const n = addresses.indexOf(step.actor);
        requireThat(run.addresses && n >= 0 && (phase === "admit" || phase === "step"),"Unknown caller action");
        sample(callers[n].history[offsets[n]].input);
        advance(step.actor,tasks[n][offsets[n]++]);
        if (phase === "admit") {
          requireThat(same(tickets.slice(0,-1),before) && tickets.length === before.length+1 &&
            tickets.at(-1).batch === null && tickets.at(-1).route[0] === ids[n],"Wrong caller admission");
        } else requireThat(same(tickets,before),"Unexpected change during caller action");
      } else if (phase === "admit") {
        const n = admitted++;
        requireThat(!run.addresses && w === 0 && n < run.size,"Out of order admission");
        const stop = callers[n].checkpoints.findIndex(c=>c.local.length > 0);
        requireThat(stop >= 0,"Missing local admission");
        while (offsets[n] <= stop) {
          sample(callers[n].history[offsets[n]].input);
          advance(n+1,tasks[n][offsets[n]++]);
        }
        requireThat(same(tickets.slice(0,-1),before) && tickets.length === before.length+1 &&
          tickets.at(-1).batch === null,"Wrong admission order");
      } else if (phase === "flush") {
        sample(observed.history[0].input);
        const init = observed.history[0].input.init;
        requireThat(!w && before.length === run.size && same(tickets,before.map(t=>({...t,batch:init.batch}))) &&
          same(tickets,run.assigned) && same(init.head,tickets[0].subject) &&
          same(init.tail,option(tickets[1]?.subject)),"Wrong assignment or worker input");
        advance(undefined,batch[w++]);
      } else if (phase === "publish") {
        const head = assigned(before)[0];
        checkReceipt(step,head);
        const expected = before.map(t=>t === head ? {...t,answer:step.resumed.delivered} : t);
        requireThat(same(tickets.slice(0,before.length),expected) &&
          (tickets.length === before.length || tickets.length === before.length+1 &&
            tickets.at(-1).batch === null && tickets.at(-1).route[0] === head.route[0]),
          "Changed ticket outside publication");
        sample(observed.history[w].input);
        const n = ids.indexOf(head.route[0]);
        const input = callers[n]?.history[offsets[n]]?.input;
        requireThat(input && same(input.route,head.route) && same(input.event.payload,step.resumed.delivered) &&
          input.atMs === observed.history[w]?.input.atMs,"Missing atomic caller resume");
        advance(addresses[n],batch[w++],tasks[n][offsets[n]++]);
        publications++;
      } else {
        requireThat(same(tickets,before),"Unexpected queue change during "+phase);
        if (phase === "step") {
          requireThat(w,"Worker step before assignment");
          sample(observed.history[w].input);
          advance(undefined,batch[w++]);
        } else if (phase === "rollback") rollbacks++;
        else requireThat(phase === "reopen" && cut === queue.length-1,"Unrecognized store cut");
      }

      if (w) requireThat((assigned(tickets)[0]?.seq ?? null) === observed.checkpoints[w-1].headSeq,
        "Different assigned head at worker decision");
      for (const [n,id] of ids.entries()) {
        const expected = callers[n].checkpoints[offsets[n]-1]?.local ?? [];
        requireThat(same(tickets.filter(t=>t.route[0] === id).map(withoutBatch),expected),
          "Queue and caller history disagree");
      }
      const order = pending(tickets).map(t=>addresses[ids.indexOf(t.route[0])]);
      for (const v of positions.keys()) {
        const s = g.states[v];
        if (!same(s.queue,order) || s.assigned !== assigned(tickets).length ||
            s.turn !== (publications%2 === 1)) positions.delete(v);
      }
      requireThat(positions.size,"Different store at "+phase);
    }
    requireThat(w === batch.length && tasks.every((r,i)=>r.length === offsets[i]) &&
      run.published === publications && rollbacks === run.steps.filter(s=>s.rolledBack).length &&
      same(run.waiting,pending(queue.at(-1).tickets).map(t=>t.route[0])),"Incomplete published prefix");
    requireThat(cursor === work.length,"Unmatched shared worker revisions");
    return {status:"matched",decisions,cuts:cut,publications,rollbacks,checked:stats.checked,
      work:work.map(({actor,after,action})=>({actor,after,action})),commits:positions.values().next().value};
  } catch (e) {
    return {status:"mismatch",cut,decisions,reason:e.message};
  }
}
