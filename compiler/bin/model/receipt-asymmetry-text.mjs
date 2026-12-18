import {join} from "node:path";
import {predicate} from "./induction-text.mjs";
import {observed} from "./invariant-samples.mjs";
import {input,start} from "./order-formula.mjs";
import {checkedAsymmetry} from "./receipt-asymmetry.mjs";

const show=x=>x===undefined?"absent":JSON.stringify(x);

function lines(row,brief) {
  const {sample:s,target,loss,required:{fact,lines}}=row;
  const {control:c,difference:d}=s;
  const direct=c.changed==="direct";
  const from=direct?s.start.state.tag:s.recovered.history.steps[0].state;
  const handler=from+" on "+row[c.changed]+" (L"+lines.join(", L")+")";
  const triple=fact.op==="forbids";
  const name=k=>k.replace(/^input\./,triple?"":"reply.");
  const vars={start:s.start.inputs[0].init,input:s.direct.history.inputs[0].event.payload};
  const keys=[fact.a,fact.b,fact.c,fact.plus].filter(k=>typeof k==="string" && k!==row.field && (start(k) || input(k)));
  const fixed=keys.map(k=>name(k)+" = "+show(observed(vars,k))).join(triple?" and ":", ");
  const index=triple?[fact.a,fact.b,fact.c].indexOf(row.field):-1;
  const ask=triple?name(row.field)+" = "+!fact.values[index]:predicate(fact,"reply");
  const which=c.field.path.join(".")||"the reply";
  const what=d.path.join(".").replace(/^views\./,"")||"the result";
  const via=loss==="UncertainCrash"?"after reopening":"after lookup";
  const text=[
    "Proved · "+handler+" needs "+ask+" for "+target+(triple?" when "+fixed:"")+".",
    "SQLite · "+(fixed && !triple?fixed+". ":"")+"Both reached "+target+" with "+which+" = "+show(c.field.after)+".",
    "Changing only "+which+" changed only the "+c.changed+" answer ("+show(c.field.after)+" → "+show(c.field.before)+").",
    "Same receipt · "+what+" was "+show(d.before)+" directly and "+show(d.after)+" "+via+"."
  ];
  if (!brief) text.push("  "+loss+" · "+row.direct+" vs "+row.recovered+".");
  return text;
}

export function receiptRequirementLines(e,out,brief=false) {
  const f=e.currentInduction,x=e.currentExecutions;
  if (x?.status!=="sampled" || x.program?.ignoredEnforcements || x.program?.digest!==f?.digest) return [];
  const rows=checkedAsymmetry(e.receiptAsymmetry,f,out && join(out,"current"));
  if (brief) return rows.length?lines(rows[0],true):[];
  if (!rows.length) return [];
  // For a long list, show one example per loss and side. The full
  // set, including every fixed value, remains in the report.
  const group=rows.length>8 || rows.some(r=>r.required.fact.op==="forbids");
  const shown=group?[...Map.groupBy(rows,r=>r.loss+" "+r.sample.control.changed).values()].map(xs=>xs[0]):rows;
  return ["One receipt field changed in both routes. Each comparison uses four SQLite histories.",
    ...shown.flatMap(r=>lines(r,false)),
    ...(shown.length<rows.length?[rows.length+" comparisons in the report. Showing "+shown.length+"."]:[]),
    "The proof concerns entry in the named handler. The services are simulated. A shared field need not be a unique key."];
}
