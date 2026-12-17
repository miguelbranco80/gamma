// Describe one complete path from an opening with record edits to a
// terminal calculation. Keep the ordinary summary on any gap. Only the
// stored example can describe a failed guess, never a solver model.
import {checkedActions} from "./caller-action-run.mjs";
import {show} from "./decision-formula-text.mjs";
import {checkedEvents} from "./event-coverage.mjs";
import {recordText} from "./event-record-choice.mjs";
import {checkedRules} from "./event-replay.mjs";
import {checkedInputEffects} from "./input-effect.mjs";
import {same} from "./load.mjs";
import {checkedFinalReads} from "./final-reads.mjs";
import {integerLine,publicLine,publishTests} from "./allocation-context.mjs";
import {bandLine} from "./result-bands.mjs";
import {disagreementLines} from "./split-text.mjs";
import {checkedStart} from "./start-replay.mjs";

const plain=c=>!c.unknown.length && !c.queue && !c.arm && !c.tags?.length &&
  !c.requests?.length && !c.options?.length && !c.selection && !c.sites && !c.reply;
const kept=v=>same(v.value,{key:v.field});
const name=k=>k.replace(/^saved\./,"");

// Make an update relative to its own destination. Keep a cross-record
// reference explicit, even if several input events have identical shapes.
function relative({field,tree}) {
  let foreign=false;
  function source(k) {
    if (k===field || k.startsWith(field+".")) return "saved"+k.slice(field.length);
    if (k.startsWith("saved.")) foreign=true;
    return k;
  }
  function expr(x) {
    if (!Array.isArray(x)) return x;
    if (x[0]==="field") return ["field",source(x[1]),x[2]];
    return x.map(expr);
  }
  function node(x) {
    if (!x.from) return {test:expr(x.test),yes:node(x.yes),no:node(x.no)};
    return {from:source(x.from),overrides:x.overrides.map(v=>({...v,from:source(v.from)}))};
  }
  const body=node(tree);
  return foreign?undefined:body;
}

function replacement(tree) {
  if (!tree.test) return;
  const {yes,no,test:[op,a,b]}=tree;
  if (!yes.from || !no.from || yes.overrides.length || no.overrides.length ||
      ![">",">=","<","<="].includes(op) || a[0]!=="field" || b[0]!=="field" ||
      a[2]!=="number" || b[2]!=="number") return;
  const take=yes.from==="saved"?no.from:yes.from;
  if (!take.startsWith("input.") || (yes.from===take?no:yes).from!=="saved") return;
  const left=a[1].startsWith(take+"."), [x,y]=left?[a,b]:[b,a];
  const key=x[1].slice(take.length+1);
  if (!/^\w+$/.test(key) || x[1]!==take+"."+key || y[1]!=="saved."+key) return;
  // Reverse the order test when the operands swap. Complement it
  // when a true result chooses the saved value.
  const higher=(op[0]===">")===left;
  if (higher!==(yes.from===take)) return;
  const equal=op.includes("=")===(yes.from===take);
  return "Replace the record with "+take+" for a higher "+key+". On a tie, "+
    (equal?"replace it too.":"keep the saved record.");
}

function updates(rows,state) {
  const groups=new Map(), lines=[];
  for (const {claim:{cells,event}} of rows) {
    const [c]=cells,record=c.calculation?.record;
    if (cells.length!==1 || c.entered || c.to!==state || c.condition || !record ||
        !/^saved\.\w+$/.test(record.field) ||
        !c.values.every(v=>v.field.startsWith(record.field+".") || kept(v))) return;
    const tree=relative(record);
    if (!tree) {
      lines.push(event+" · "+recordText(record)+".");
      continue;
    }
    const key=JSON.stringify(tree);
    if (!groups.has(key)) groups.set(key,{tree,items:[]});
    groups.get(key).items.push(event+" → "+name(record.field));
  }
  for (const {tree,items} of groups.values()) {
    lines.push(items.join(", ")+".");
    lines.push(replacement(tree)??"For each record · "+recordText({field:"saved",tree})+".");
  }
  return lines.flatMap(text=>{
    const parts=[];
    for (const x of text.split("\n").map(y=>y.trim())) {
      if (parts.length && parts.at(-1).length+x.length<126) parts[parts.length-1]+=" "+x;
      else parts.push(x);
    }
    return parts;
  });
}

function finish(row,c) {
  const {event,claim:{cells}}=row;
  const title=event+" → "+c.to;
  if (cells.length===1 && !c.condition) return [title+"."];
  const stay=cells.find(x=>x!==c);
  const tests=publishTests(c.condition,stay?.condition);
  if (cells.length!==2 || !tests?.length || stay.calculation || stay.equations ||
      stay.to!==row.state || stay.entered || !stay.values.every(kept)) return;
  const groups=new Map();
  for (const t of tests) {
    const key=t.left.match(/^input\.(\w+)$/)?.[1];
    const [root,owner,score,extra]=t.right?.split(".")??[];
    if (!key || root!=="saved" || owner!==key || !score || extra || t.type!=="number") return;
    const sign=({"==":"=","<=":"≤",">=":"≥","<":"<",">":">"})[t.op];
    if (!sign) return;
    const rule=sign+" saved "+score;
    if (!groups.has(rule)) groups.set(rule,[]);
    groups.get(rule).push(key);
  }
  const rules=[...groups].map(([rule,keys])=>keys.join(", ")+
    (rule.startsWith("= ")?(keys.length>1?" each match":" matches")+" the "+rule.slice(2):" "+rule));
  const text=title+" if "+rules.join(" and ")+".";
  return text.length<=105?[text+" Otherwise unchanged."]:[text,"Otherwise unchanged."];
}

function allocation({parts,target,capacity,order,remainder}) {
  const [a,b]=parts.map(p=>name(p.field)), sum=a+" + "+b;
  const winner=order.endsWith("first")?a:b;
  const limits=parts.map(p=>"0 ≤ "+name(p.field)+" ≤ "+show(p.limit));
  const lines=["Proved · target for "+sum+" · "+show(target)+".",
    ...limits.join(" · ").length<=126?[limits.join(" · ")]:limits,
    (capacity===undefined?"No separate total cap":sum+" ≤ "+show(capacity))+"."];
  const tie=order.startsWith("balanced")?
    "Closest total, then smallest gap between amounts, then larger "+winner+".":
    "Closest total, then maximize "+winner+".";
  if ((lines.at(-1)+" "+tie).length<=126) lines[lines.length-1]+=" "+tie;
  else lines.push(tie);
  if (remainder) lines.push(name(remainder.field)+" = "+
    (remainder.sign===1?"target − ("+sum+")":"("+sum+") − target")+".");
  return lines;
}

export function allocationBrief(report,digest) {
  const e=report.evidence;
  const result=r=>r.claim?.cells?.some(c=>c.terminal && c.bands);
  if (!e.eventRules?.rows?.some(result) && !e.eventRules?.direct?.some(result)) return [];
  if (report.status!=="analyzed" || report.files.length!==1 || !digest || e.recovery ||
      e.currentInduction?.status!=="proved" || e.currentInduction.digest!==digest ||
      e.currentExecutions?.status!=="sampled" || e.currentExecutions.program?.digest!==digest ||
      e.currentExecutions.program.ignoredEnforcements!==0) return [];
  const start=checkedStart(e.startRules,digest)?.claim, opening=start?.cells?.[0];
  const actions=checkedActions(e.callerActions,digest);
  const counts=checkedEvents(e,digest)?.totals;
  const rows=checkedRules(e.eventRules,digest,{direct:true});
  const terminal=rows.filter(r=>r.claim.cells.some(c=>c.terminal));
  const row=terminal[0], ends=row?.claim.cells.filter(c=>c.terminal);
  const c=ends?.[0], state=opening?.to;
  if (!opening || start.boundary || start.assignment || !start.direct || start.cells.length!==1 || !plain(opening) || !opening.entered ||
      terminal.length!==1 || ends.length!==1 || !c.bands || !c.entered ||
      !same(actions?.live,[state]) || !same(actions.finals,[c.to]) ||
      !same(actions.callers.toSorted(),rows.map(r=>r.event).sort()) ||
      counts?.handlers!==rows.length || counts.complete!==rows.length || counts.alarms ||
      !rows.every(r=>r.state===state && r.complete && r.targets===r.examples.length && !r.claim.boundary &&
        !r.claim.timer && r.claim.cells.every(plain))) return [];
  const final=checkedFinalReads(e,digest);
  if (!same(final?.rule.terminal,[c.to]) || final.open.length ||
      !final.replay.samples.some(x=>x.state.tag===c.to)) return [];
  const saved=opening.values.map(x=>x.field).sort();
  for (const r of rows) for (const x of r.claim.cells)
    if (!x.terminal && !same(x.values.map(v=>v.field).sort(),saved)) return [];
  const changes=rows.filter(x=>x!==row);
  const inputs=integerLine(e,digest,changes.map(x=>x.event),row.event);
  const view=publicLine(e,digest,opening,c);
  if (!inputs || !view) return [];
  const edits=updates(changes,state), gate=finish(row,c);
  const comparison=disagreementLines(c,row.examples);
  if (!edits || !gate || !c.split && !comparison.length) return [];
  const body=[...edits,...gate];
  body[0]=state+" · "+body[0];
  body.unshift(inputs,view);
  if (c.split) {
    body.push(...allocation(c.split));
    if (comparison.length) {
      const v=row.examples.find(x=>x.index===c.index && x.comparison).comparison;
      // The compact form already names the same target and both amounts.
      if (v.violation==="difference") {
        if (!same(v.target,c.split.target) || !same(v.fields,c.split.parts.map(p=>p.field))) return [];
        comparison.length=2;
      }
      if (comparison.join(" ").length<=126) body.push(comparison.join(" "));
      else body.push(...comparison);
    }
  } else body.push("No allocation proof. Check this comparison.",...comparison);
  const labels=bandLine(c,true)+".";
  if (c.split?.remainder && !comparison.length && body.at(-1).length+labels.length<126)
    body[body.length-1]+=" "+labels;
  else body.push(labels);
  const pairs=checkedInputEffects(row,digest);
  const fixed=pairs.filter(x=>!x.changed).map(x=>x.field);
  if (fixed.length) body.push("For a completed "+row.event+", changing only "+fixed.join(" or ")+" preserves the result.");
  body.push("Fresh commits, one owner, same build and intact SQLite. "+c.to+" locks the displayed result. Check each limit.");
  return body.length<=12 && body.every(line=>line.length<=126 && line.trim().replace(/\s+/g," ")===line)?body:[];
}
