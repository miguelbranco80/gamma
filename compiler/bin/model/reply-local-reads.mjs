// A single proof for the selected result and every supported field of
// the same caller. Retain both tickets and the full input to the nested
// step. Never use a direct call to a handler as evidence of delivery.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {show} from "./decision-formula-text.mjs";
import {valueText} from "./event-rule-text.mjs";
import {valueAt} from "./event-values.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {localReadRule} from "./reply-local-proof.mjs";
import {localDeliveries} from "./reply-local-run.mjs";
import {ticketLines} from "./reply-tickets.mjs";

const path=f=>[f.view,...f.to].join(".");
const stamp=({digest,writer,rows})=>hash(JSON.stringify([digest,writer,rows]));
const check=(x,msg)=>{if (!x) throw new RequestMismatch(msg);};

export function checkLocalExample(claim,writer,e) {
  const {prior,context,input,state,views}=e;
  check(e.writer.digest===writer && prior.tag===claim.state && input.event.kind===claim.event &&
    e.operation===claim.event.split("::")[0] && same(e.inputs.at(-1),input),
    "Different caller, linked Writer or local delivery");
  const vars={saved:prior.value,start:context,input:input.event.payload,now:input.atMs};
  const selected=claim.cells.filter(c=>!c.condition || matchesCondition(c.condition,vars)),[cell]=selected;
  check(selected.length===1 && cell.to===state.tag && cell.tag===state.value?.tag,
    "Different caller result after local delivery");
  for (const {tail,value} of cell.values) {
    const expected=valueAt(value,vars);
    check(expected!==undefined && same(observed({result:state.value.value},"result"+tail),expected),
      "Different returned "+cell.tag+tail);
  }
  for (const {field,option,value} of cell.outputs) {
    const x=value && valueAt(value,vars);
    const want=option==="None"?{tag:"None"}:option==="Some"?{tag:"Some",value:x}:x;
    check((option==="None" || typeof x==="string") && same(observed(views,path(field)),want),
      "Different public "+path(field)+" after local delivery");
  }
  return claim.cells.indexOf(cell);
}

export async function replyLocalReads(compiler,file,digest,projection,out,peer) {
  if (!projection?.views || !Object.keys(projection.views).length) return;
  const rows=[], report={status:"analyzed",digest,rows,
    scope:"Successful reads at the joint commit of a matching Writer answer. input is the accepted local payload. saved is the caller before resumption.",
    limits:"The proof concerns the caller. The two-ticket histories simulate remote answers and use a test evidence verifier. No proof of external truth, admission, eventual delivery or other schedules."};
  try {
    const plan=inductionPlan(compiler,file,digest,{views:true});
    if (!plan.replySchema.task || !plan.replySchema.operations.some(o=>o.mode==="local")) return;
    const p=await enforcedProgram(compiler,file);
    const inputs=replyInventory(plan,p).rows.filter(r=>r.mode==="local" && r.handling==="on" &&
      !r.field.unsupported && ["String","Option"].includes(r.field.type));
    if (!inputs.length) return;
    const selected=[];
    for (const group of Map.groupBy(inputs,r=>JSON.stringify([r.state,r.event])).values()) {
      if (rows.length>=8) {report.truncated=true;break;}
      const [{state,event,line}]=group;
      const row={state,event,line,fields:group.map(r=>r.field),status:"open"};
      rows.push(row);
      try {selected.push({row,...localReadRule(plan,p,projection,row)});}
      catch(e) {row.reason=e.message.slice(0,185);}
    }
    if (!selected.length) return report;
    const replay=await localDeliveries(compiler,file,digest,peer);
    check(replay.status!=="disagreement",replay.error);
    requireThat(replay.status==="sampled" && replay.writer?.digest && replay.digest===digest,
      replay.error??"Missing linked Writer examples");
    report.writer=replay.writer;
    report.explored=replay.explored;
    report.gaps=replay.gaps;
    for (const {row,claim,script,expected} of selected) {
      const examples=replay.examples.filter(e=>e.prior.tag===claim.state && e.input.event.kind===claim.event)
        .map(e=>({...e,case:checkLocalExample(claim,report.writer.digest,e)}));
      if (!claim.cells.every((c,i)=>examples.some(e=>e.case===i))) {
        row.reason="Missing paired SQLite history for a local outcome";
        continue;
      }
      const proof={digest:hash(script),expected};
      if (out) {
        proof.file="reply-local-"+rows.indexOf(row)+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
      Object.assign(row,{status:"proved",claim,proof,examples});
    }
    report.evidence=stamp(report);
  } catch(e) {
    report.status=e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified";
    report.error=e.message.slice(0,200);
    for (const row of rows) row.status="open";
  }
  return report;
}

function checked(report,digest,writer) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed" || !writer ||
      report.writer?.digest!==writer || !Array.isArray(report.rows) || report.evidence!==stamp(report)) return [];
  const rows=report.rows.filter(r=>r.status==="proved");
  for (const {state,event,line,fields,claim,proof,examples} of rows) {
    if (!proof?.digest || !claim?.cells.length || claim.state!==state || claim.event!==event ||
      claim.line!==line || !same(claim.fields,fields) || !same(proof.expected,[...claim.cells.map(()=>"sat"),"unsat"]) ||
      !claim.cells.every((c,i)=>same(c.outputs.map(o=>o.field),fields) &&
        examples.some(e=>e.case===i && e.writer.digest===writer && e.state.value.tag===c.tag))) return [];
  }
  return rows;
}

export function checkedLocalReads(report,digest,writer=report?.writer?.digest) {
  return checked(report,digest,writer).flatMap(({state,event,line,fields})=>
    fields.map(field=>({state,event,line,field})));
}

export function ticketExamples(report,digest,brief=false) {
  return checked(report,digest,report?.writer?.digest).flatMap(row=>ticketLines(row.examples))
    .filter(line=>!brief || line.length<=126);
}

export function localReadLines(report,digest) {
  const lines=[];
  for (const {state,event,claim} of checked(report,digest,report?.writer?.digest)) {
    for (const {tag,condition,outputs} of claim.cells) {
      const when=condition?" if "+show(["and",...condition.rule]):"";
      const values=outputs.map(({field,option,value})=>{
        const x=value && valueText(value,"String");
        return path(field)+" = "+(option==="None"?"None":option==="Some"?"Some("+x+")":x);
      });
      lines.push(state+" · "+event+when+" → "+tag+" · "+values.join(", ")+".");
    }
  }
  return lines;
}

// Compare fields within a single view. A legacy ticket and its successor
// can intentionally expose the same receipt. Keep this a fact, even when
// an independent control also found a stored change the display hid.
export function localHighlights(report,digest) {
  const candidates=[];
  for (const {state,event,claim,examples} of checked(report,digest,report?.writer?.digest)) {
    const {cells}=claim, tags=[...new Set(cells.map(c=>c.tag))].join("/");
    const common=cells[0].outputs.filter((o,i)=>o.option==="Some" && o.value?.key?.startsWith("input") &&
      o.value.delta===undefined && cells.every(c=>c.outputs[i].option==="Some" && same(o.value,c.outputs[i].value)));
    for (const outputs of Map.groupBy(common,o=>o.field.view).values()) {
      const groups=Map.groupBy(outputs,o=>o.value.key);
      const duplicate=[...groups.values()].find(g=>g.length>1);
      const headline=state+" · "+event+" → "+tags+" · ";
      const detail=duplicate?duplicate.map(o=>path(o.field)).join(" and ")+
        (duplicate.length===2?" both show ":" all show ")+duplicate[0].value.key :
        outputs.map(o=>path(o.field)+" shows "+o.value.key).join(", ");
      const line=headline+detail+".";
      const hidden=examples.find(e=>e.change?.kind==="hidden");
      const lines=[line];
      if (hidden) {
        const [{path:parts}]=hidden.change.payload;
        lines.push("SQLite · Changing only "+["input",...parts].join(".")+
          " changed the stored result. All public views stayed the same.");
      }
      candidates.push({lines,rank:(duplicate?100:0)+outputs.length});
    }
  }
  return candidates.sort((a,b)=>b.rank-a.rank).map(c=>c.lines);
}
