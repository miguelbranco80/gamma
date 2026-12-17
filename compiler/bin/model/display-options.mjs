// A missing copy is not evidence of None. Check each explicit constructor
// against the source plan for this build, including unreachable view arms.
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {show} from "./decision-formula-text.mjs";
import {checkOption,computed} from "./option-expressions.mjs";

const option=t=>t==="Some" || t==="None";
const path=({view,to})=>[view,...to].join(".");
const key=({state,variant})=>variant===null ? state : state+"."+variant;
const stamp=(digest,row)=>hash(JSON.stringify([digest,row.field,row.cases]));

function *domain(states,table,conditional) {
  // A conditional has no constant TLC tag. Only accept that omission
  // for a complete explicit branch pair in the checked source.
  const required=states.map(s=>s.tag).filter(s=>!conditional.has(s));
  requireThat(same(Object.keys(table??{}).sort(),required.sort()) &&
    (required.length || table===undefined),"Incomplete state table");
  for (const {tag:state,terminal,slots} of states) {
    if (conditional.has(state)) {
      yield {state,variant:null,tag:"Conditional"};
      continue;
    }
    const answer=table[state];
    if (option(answer)) {
      yield {state,variant:null,tag:answer};
      continue;
    }
    // A direct match in a terminal view has one arm for every declared
    // constructor. The source plan emits this whole set of bits or none.
    const names=Object.keys(slots).filter(k=>k.startsWith("saved.#is_")).map(k=>k.slice("saved.#is_".length));
    requireThat(terminal && names.length && same(names.sort(),Object.keys(answer??{}).sort()),
      "Incomplete variant table in "+state);
    for (const variant of names) yield {state,variant,tag:answer[variant]};
  }
}

function mapping(states,table,constructors,copies) {
  const answers=Map.groupBy(constructors,key);
  const sources=Map.groupBy(copies,key);
  const cases=[];
  const conditional=new Set(constructors.filter(c=>c.present!==undefined).map(c=>c.state));
  for (const cell of domain(states,table,conditional)) {
    const id=key(cell), rows=answers.get(id), values=sources.get(id)??[];
    requireThat((option(cell.tag) || conditional.has(id)) && rows?.length===1 && rows[0].tag===cell.tag,
      "Missing or different source constructor in "+id);
    const {line,literal,formula,present,source}=rows[0];
    const copy=cell.tag==="Some" && literal===undefined && !computed(rows[0]);
    requireThat(values.length===Number(copy),"Missing or ambiguous payload source in "+id);
    if (copy) {
      const base=cell.variant===null ? "saved" : "saved.value";
      cell.source=[base,...values[0].from].join(".");
    } else if (computed(rows[0])) {
      checkOption(rows[0],states.find(s=>s.tag===cell.state));
      if (present!==undefined) cell.present=present;
      if (formula!==undefined) cell.formula=formula;
      if (source!==undefined) cell.source=source;
    }
    if (literal!==undefined) cell.literal=literal;
    cases.push({...cell,line});
    answers.delete(id);
    sources.delete(id);
  }
  requireThat(cases.length && !answers.size && !sources.size,"Extra or missing view arms");
  return cases;
}

export function displayOptions(compiler,file,digest,projection) {
  if (!projection?.viewOptionExpressions?.length &&
    !Object.entries(projection?.views??{}).some(([k,v])=>k.endsWith(".tag") &&
    Object.values(v??{}).some(t=>option(t) || (t && typeof t==="object" && Object.values(t).some(option))))) return;
  const rows=[];
  const report={status:"unverified",digest,rows,
    scope:"Successful reads of well-typed snapshots in every declared state. saved is the current state payload. For a matched variant, saved.value is its payload.",
    limits:"Checked constructors, direct saved copies, primitive literals, integer offsets and explicit numeric presence tests. No claim of reachability, read availability, storage history or host rendering."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    requireThat(digest && plan.digest===digest && same(plan.viewCopies,projection.viewCopies),
      "Missing build digest or changed view copies");
    requireThat(same(plan.viewOptions.filter(computed),projection.viewOptionExpressions??[]),
      "Changed optional expressions");
    const copies=Map.groupBy(plan.viewCopies.filter(c=>c.to.at(-1)==="value"),
      c=>[c.view,...c.to.slice(0,-1)].join("."));
    for (const [field,constructors] of Map.groupBy(plan.viewOptions,path)) {
      const row={field,status:"open"};
      rows.push(row);
      try {
        requireThat(same(projection.views[field],{}),"Missing or contradictory optional field");
        row.cases=mapping(plan.states,projection.views[field+".tag"],constructors,copies.get(field)??[]);
        row.proof={evidence:stamp(digest,row)};
        row.status="proved";
      } catch (error) {row.reason=error.message.slice(0,160);}
    }
    if (!rows.length) return;
    report.status="analyzed";
  } catch (error) {report.error=error.message.slice(0,160);}
  return report;
}

function equation(row,brief) {
  const byValue=Map.groupBy(row.cases,c=>{
    if (c.tag==="None") return "None";
    const some="Some("+(c.formula ? show(c.formula) : c.source??JSON.stringify(c.literal))+")";
    return c.present ? "("+some+" if "+show(c.present)+", else None)" : some;
  });
  const prefix="Proved on successful reads · "+row.field+" = ";
  if (byValue.size===1) return prefix+[...byValue.keys()][0]+" in every state.";
  const missing=byValue.get("None");
  byValue.delete("None");
  const names=cells=>cells.map(key).join("/");
  const text=prefix+[...byValue].map(([value,cells])=>value+" in "+names(cells)).join(", ");
  const full=text+(missing ? ", None in "+names(missing) : "")+".";
  return brief && missing && full.length>126 ? text+", else None." : full;
}

export function optionLines(report,digest,brief=false) {
  if (!digest || report?.status!=="analyzed" || digest!==report.digest) return [];
  const lines=report.rows.filter(row=>row.status==="proved" && row.cases?.length &&
    row.proof?.evidence===stamp(digest,row)).map(row=>equation(row,brief));
  if (!brief) return lines;
  return lines.filter(s=>s.length<=126 && s.replace(/\s+/g," ")===s)
    .sort((a,b)=>Number(a.includes("else None"))-Number(b.includes("else None")) || a.length-b.length).slice(0,1);
}
