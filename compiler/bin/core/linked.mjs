// Finite composition of two checked endpoint schedules and one store.
// Positions are 1-based. Zero denotes an unstarted task or an idle worker.
// The queue stores caller addresses. The active batch is a frozen prefix.
// One wait per caller lets us reuse an address only after retiring it.
import { requireThat } from "../model/load.mjs";
import { describeState } from "./schedule.mjs";

const callers = [1,2];
const variables = ["tasks","worker","queue","assigned","turn","declined","online"];
const key = s=>JSON.stringify(variables.map(k=>s[k]));
const count = (row,kind)=>row?.marks.filter(k=>k.startsWith(kind+"/")).length ?? 0;
const veto = ["bad/batch/capacity","bad/batch/subject","bad/batch/complete"];

// Read the local transition systems, including restarts and external
// result choices. The product rules below never choose a program row
// that is unavailable at that endpoint. The TLA+ composition takes
// these endpoint tables as input, independently of the product search.
function endpoint(g,task) {
  requireThat(!g.fifo && !g.states.some(s=>s.provisional),"Unsupported joint FIFO");
  const start = task ? "Start" : "Flush";
  const blank = {tag:"",online:true,terminal:false,waiting:false,tickets:0,
    crash:0,reopen:0,resume:[],steps:[]};
  const cells = [blank,...g.states.map((s,i)=>{
    const c = g.cells[s.pc];
    return {tag:c.tag,online:s.online,terminal:c.terminal,waiting:!!c.waiting,
      tickets:c.tickets ?? 0,crash:i+1,reopen:i+1,resume:[],steps:[]};
  })];
  const actions = new Set();
  function add(src,action,to) {
    const cell = cells[src], next = cells[to];
    if (action === "Next") return;
    if (action === "Crash" || action === "Reopen") {
      cell[action.toLowerCase()] = to;
      return;
    }
    const row = g.states[to-1].last[0], move = g.table.moves[row-1];
    const posts = count(move,"post"), answers = count(move,"answer");
    requireThat(task ? !answers && posts <= 1 : !posts,"Unexpected local transfer");
    // An invalid assignment, destination or number of transfers is
    // rejected in LocalQueue.commit. Cursor assertions are separate.
    if (!task && veto.some(k=>move?.marks.includes(k))) return;
    requireThat(answers <= 1,"Multiple local answers in a transaction");
    const edge = {action,to,row,post:!!posts,reply:!!answers};
    if (action === "Answer") {
      requireThat(task && cell.waiting,"Answer without a caller");
      cell.resume.push(edge);
      return;
    }
    if (!task && !src) edge.width = next.tickets+answers;
    actions.add(action);
    cell.steps.push(edge);
  }
  for (const i of g.starts) add(0,start,i+1);
  for (const [i,edges] of g.edges.entries())
    for (const {to,action} of edges) add(i+1,action,to+1);
  for (const c of cells.slice(1)) {
    requireThat(c.terminal || (c.online ? !cells[c.crash].online : cells[c.reopen].online),
      "Missing endpoint restart");
  }
  return {g,cells,actions:[...actions]};
}

function claims(task) {
  const checks = [{id:"flush",name:"FlushReady",key:"flush"},
    {id:"drain",name:"Answers",key:"drain"},
    ...task.table.shape.temporal.map(({id,label},i)=>({id,name:"Caller"+(i+1)+"_"+label,key:"Live_"+label}))];
  return [...checks,...checks.slice(1).map(p=>({...p,service:true,key:"service/"+p.key}))];
}

function responses(g,p) {
  const s = i=>g.states[i];
  // turn flips on a successful publication, even if the resumed task
  // immediately posts another request. Under FIFO, progress at every
  // nonempty head eventually retires each particular ticket.
  if (p.id === "drain" || p.id === "flush") {
    const flush = p.id === "flush";
    return [false,true].map(turn=>({
      trigger:i=>s(i).turn === turn && s(i).queue.length > 0 && (!flush || s(i).worker === 0),
      goal:i=>s(i).turn !== turn || (flush && s(i).worker !== 0)
    }));
  }
  const c = g.task.g;
  const at = (i,id)=>c.cells[c.states[s(i).tasks[id-1]-1]?.pc];
  return callers.map(id=>({
    trigger:i=>!!at(i,id)?.triggers.includes(p.id),goal:i=>!!at(i,id)?.responses.includes(p.id)
  }));
}

function describe(g,i,action) {
  const s = g.states[i];
  const step = g.labels.find(k=>k?.name === action);
  return {online:s.online,queue:s.queue,assigned:s.assigned,turn:s.turn,declined:s.declined,
    ...(step && {actor:step.actor ? "caller-"+step.actor : "worker",action:step.action}),
    tasks:s.tasks.map(id=>id ? describeState(g.task.g,id-1) : null),
    worker:s.worker ? describeState(g.writer.g,s.worker-1) : null};
}

export function linked(caller,worker) {
  const local = caller.table.shape.local;
  requireThat(local?.tags.length === 1 && !caller.table.shape.worker && worker.table.shape.worker &&
    !worker.table.shape.local && caller.ordered === worker.ordered,"Expected compatible endpoint schedules");
  const task = endpoint(caller,true), writer = endpoint(worker,false);
  const labels = [null], index = new Map();
  for (const actor of [...callers,0]) {
    for (const action of (actor ? task : writer).actions) {
      const name = "Act("+labels.length+")";
      labels.push({actor,action,name,fair:!["Start","Caller","Regress"].includes(action)});
      index.set(actor+"/"+action,name);
    }
  }
  const states = [], seen = new Map(), edges = [];
  function intern(s) {
    const id = key(s);
    if (seen.has(id)) return seen.get(id);
    requireThat(states.length < 30000,"Joint state budget exceeded");
    const batch = writer.cells[s.worker];
    requireThat(s.assigned === batch.tickets && !!s.worker === (s.assigned > 0) &&
      s.assigned <= s.queue.length && new Set(s.queue).size === s.queue.length &&
      s.queue.every(n=>callers.includes(n)),"Assignment disagrees with worker");
    for (const n of callers)
      requireThat(task.cells[s.tasks[n-1]].waiting === s.queue.includes(n),"Queue disagrees with caller "+n);
    for (const c of [batch,...s.tasks.map(n=>task.cells[n])])
      requireThat(!c.tag || c.terminal || c.online === s.online,"Divergent restart");
    seen.set(id,states.length);
    states.push(s);
    edges.push([]);
    return states.length-1;
  }
  const starts = new Set([intern({tasks:[0,0],worker:0,queue:[],assigned:0,turn:false,declined:false,online:true})]);
  let count = 0;
  for (const [i,s] of states.entries()) {
    const {tasks,worker,queue,assigned,turn,online} = s;
    const head = queue[0], c = writer.cells[worker];
    const added = new Map();
    function add(action,patch,step={}) {
      const to = intern({...s,...patch});
      const id = action+"/"+to;
      if (added.has(id)) {
        // Two terminal worker rows may release the very same batch.
        // Keep the alternatives for concrete history correspondence.
        const prior = added.get(id);
        prior.multiplicity = (prior.multiplicity ?? 1)+1;
        if (step.row) (prior.alternatives ??= []).push(step);
        return;
      }
      const edge = {action,to,...step};
      added.set(id,edge);
      edges[i].push(edge);
      requireThat(++count <= 300000,"Joint edge budget exceeded");
    }
    add("Next",{});
    const op = online ? "crash" : "reopen";
    const after = tasks.map(n=>task.cells[n][op]);
    if (!online || worker || tasks.some((n,j)=>n !== after[j]))
      add(online ? "Crash" : "Reopen",{online:!online,tasks:after,worker:c[op]});
    for (const n of callers) for (const e of task.cells[tasks[n-1]].steps) {
      if (!online && !tasks[n-1]) continue;
      const action = index.get(n+"/"+e.action);
      add(action,{tasks:tasks.with(n-1,e.to),queue:e.post ? [...queue,n] : queue},{task:n,row:e.row});
    }
    for (const e of c.steps) {
      if (!worker && (!online || !head || e.width !== queue.length)) continue;
      const action = index.get("0/"+e.action);
      const size = worker ? assigned : queue.length;
      const next = writer.cells[e.to];
      const patch = {worker:next.terminal ? 0 : e.to,assigned:size-Number(e.reply)};
      if (!e.reply) {
        add(action,patch,{row:e.row});
        continue;
      }
      requireThat(head && size,"Publication without a ticket");
      // A rejected proposal leaves every durable field unchanged.
      // A ghost bit lets attempts recur under fair scheduling without
      // assuming that the evidence callback ever accepts a result.
      add(action,{declined:!s.declined},{decline:true});
      for (const resume of task.cells[tasks[head-1]].resume) {
        const rest = queue.slice(1);
        if (resume.post) rest.push(head);
        add(action,{...patch,turn:!turn,queue:rest,tasks:tasks.with(head-1,resume.to)},
          {row:e.row,task:head,resume:resume.row});
      }
    }
  }
  const weakActions = new Set(["Reopen",...labels.slice(1).filter(x=>x.fair).map(x=>x.name)]);
  const g = {task,writer,labels,states,edges,count,starts,seen,key,variables,describe,claims:claims(caller),branches:2,
    weak:action=>weakActions.has(action),
    strong:p=>p.service ? [(i,e)=>states[i].turn !== states[e.to].turn] : [],
    responses:p=>responses(g,p)};
  return g;
}
