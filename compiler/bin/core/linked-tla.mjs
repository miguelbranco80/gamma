import { readFileSync } from "node:fs";
import { requireThat } from "../model/load.mjs";

const bool = v=>v ? "TRUE" : "FALSE";
const seq = items=>"<<\n  "+items.join(",\n  ")+"\n>>";
const set = items=>"{"+items.join(", ")+"}";
const record = fields=>"["+Object.entries(fields).map(([key,value])=>key+" |-> "+value).join(", ")+"]";
function literal(s) {
  requireThat(/^[a-zA-Z0-9_()]*$/.test(s),"Unexpected endpoint label");
  return JSON.stringify(s);
}

function cells(endpoint) {
  const edge = e=>record({kind:literal(e.action),dest:e.to,row:e.row,width:e.width ?? 0,
    post:bool(e.post),reply:bool(e.reply)});
  return seq(endpoint.cells.map((c,id)=>record({id,tag:literal(c.tag),done:bool(c.terminal),up:bool(c.online),
    waiting:bool(c.waiting),tickets:c.tickets,crash:c.crash,reopen:c.reopen,
    steps:set(c.steps.map(edge)),resume:set(c.resume.map(edge))})));
}

export function renderLinked(g) {
  const labels = g.labels.slice(1), a = g.task.g;
  const inputs = [
    "Clients == "+cells(g.task),
    "Workers == "+cells(g.writer),
    "Actions == "+seq(labels.map(({actor,action})=>record({actor,kind:literal(action)}))),
    "FairActions == "+set(labels.flatMap((l,i)=>l.fair ? [i+1] : []))
  ];
  const claims = g.claims.filter(p=>!p.service && p.key.startsWith("Live_")).map(p=>{
    const marked = k=>set(a.states.flatMap((s,i)=>a.cells[s.pc][k].includes(p.id) ? [i+1] : []));
    return p.name+" == StableHost =>\n  (\\A n \\in Addresses : (tasks[n] \\in "+marked("triggers")+
      ") ~> (tasks[n] \\in "+marked("responses")+"))";
  });
  return readFileSync(new URL("./Linked.tla.in",import.meta.url),"utf8")
    .replace("@ENDPOINTS@",inputs.join("\n")).replace("@CLAIMS@",claims.join("\n"));
}
