// The finite graph proposes a table. Check each conclusion separately
// against every source route, even those the graph did not visit. Only
// the terminal tag and (for tasks) its constructor enter the theorem.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits = {cells:64, bytes:8<<20};
const label = cell => cell.variant ?? cell.state;
const key = (from,event) => JSON.stringify([from,event]);

// Keep both values of every modeled flag. No inference from an
// unhandled reply, an intermediate replay or a partial table.
function proposals(g,p) {
  const groups = new Map();
  for (const {src,dst,event,replyInputs} of g.edges) {
    if (!replyInputs) continue;
    const a=g.vertices[src], b=g.vertices[dst], id=key(a.tag,event);
    const fields=replyInputs.map(r=>r.field), bits=replyInputs.map(r=>r.value);
    const row=groups.get(id) ?? {from:a.tag,event,fields,cells:new Map()};
    groups.set(id,row);
    const k=bits.map(Number).join("");
    const cell={bits,state:b.tag,...(b.variant && {variant:b.variant})};
    if (!same(fields,row.fields) || a.replay || b.replay || !p.machine.terminalTags.has(b.tag) ||
        !Object.hasOwn(p.machine.source.states[a.tag].on,event) ||
        (row.cells.has(k) && !same(cell,row.cells.get(k)))) row.partial=true;
    row.cells.set(k,cell);
  }
  const rows=[];
  for (const row of groups.values()) {
    const cells=Array.from(row.cells.keys()).sort().map(k=>row.cells.get(k));
    if (row.partial || cells.length!==2**row.fields.length || new Set(cells.map(label)).size<2) continue;
    rows.push({...row,cells});
  }
  return rows;
}

function conclusions(plan,row) {
  const handlers=plan.handlers.filter(h=>h.from===row.from && h.event===row.event);
  if (handlers.length!==1) return;
  const [h]=handlers;
  const fields=row.fields.map(f=>f==="<payload>" ? "input" : "input."+f);
  if (!h.domain || !h.routes.length || h.routes.some(r=>!r.when) ||
      !fields.every(f=>h.shape[f]==="Bool" && h.vars[f])) return;
  return row.cells.flatMap(cell=>{
    const input=and([h.domain,...fields.map((f,i)=>"(= "+h.vars[f]+" "+cell.bits[i]+")")]);
    const state=plan.states.find(s=>s.tag===cell.state);
    requireThat(state?.terminal,"Missing terminal state");
    const variant=cell.variant && "saved.#is_"+cell.variant;
    const wrong=r=>{
      if (r.to!==cell.state) return "true";
      if (!variant) return "false";
      const tags=Object.keys(state.slots ?? {}).filter(k=>k.startsWith("saved.#is_"));
      if (!tags.includes(variant) || tags.some(k=>state.slots[k]!=="Bool" || !r.updates[k])) return "true";
      return or(tags.map(k=>k===variant ? "(not "+r.updates[k]+")" : r.updates[k]));
    };
    // Satisfiability only checks the scalar domain. A real machine
    // could exclude that input or never reach the handler at all.
    return [and([input,or(h.routes.map(r=>r.when))]),
      and([input,or(h.routes.map(r=>and([r.when,wrong(r)])))])];
  });
}

export function replyDecisions(compiler,file,p,g,out) {
  const rows=proposals(g,p);
  if (!rows.length) return;
  const digest=p.info.digest;
  const report={status:"open",digest,limits,rows:[],
    scope:"If the indicated reply handler commits, the listed flags determine the terminal state or result constructor. Applies to successful decisions only.",
    assumptions:"No reachability, view contents, admission, sender honesty, delivery or intended response. Owner rules can restrict which inputs commit."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    requireThat(!plan.gaps.length,"Incomplete source projection");
    let script=plan.smt, count=0;
    for (const row of rows) {
      const goals=conclusions(plan,row);
      if (!goals) continue;
      const part=goals.map(goal=>"(push 1)\n(assert "+goal+")\n(check-sat)\n(pop 1)\n").join("");
      if (count+goals.length>2*limits.cells || script.length+part.length>limits.bytes) {
        report.truncated=true;
        break;
      }
      script+=part;
      report.rows.push({...row,check:count,status:"open"});
      count+=goals.length;
    }
    if (!count) return;
    const expected=solve(script,limits).split("\n");
    requireThat(expected.length===count && expected.every(a=>["sat","unsat","unknown"].includes(a)),
      "Incomplete reply decision checks");
    const proof={digest:hash(script),expected,questions:["possible scalar input","another terminal result"]};
    if (out) {
      proof.file="reply-decisions.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    report.proof=proof;
    for (const row of report.rows)
      if (row.cells.every((_,i)=>expected[row.check+i*2]==="sat" && expected[row.check+i*2+1]==="unsat"))
        row.status="proved";
    report.status="analyzed";
  } catch (e) {report.error=e.message.slice(0,200);}
  return report;
}

export function decisionLines(runs,short=false) {
  const report=runs?.replyDecisions;
  if (runs?.status!=="sampled" || report?.status!=="analyzed" || !report.proof?.digest ||
      !report.digest || runs.program?.digest!==report.digest) return [];
  const lines=[];
  for (const row of report.rows) {
    if (row.status!=="proved" || !row.cells.every((_,i)=>
        same(report.proof.expected.slice(row.check+i*2,row.check+i*2+2),["sat","unsat"]))) continue;
    const names=row.fields.map(f=>f==="<payload>" ? "reply" : f).join(", ");
    const cells=row.cells.map(c=>c.bits.join(", ")+" → "+label(c));
    const intro="If "+row.event+" commits in "+row.from+" · ";
    if (short) {
      if (row.fields.length!==1) continue;
      const line=intro+cells.map(s=>names+"="+s).join(", ")+".";
      if (line.length<=126) return [line];
    } else lines.push(intro+names,...cells.map(s=>"  "+s));
  }
  return lines;
}
