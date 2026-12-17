// A compact description of the integer inputs and both public views.
// Only share a rule across events after checking every occurrence.
import {checkedInputRanges} from "./input-ranges.mjs";
import {same} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";

function range([lo,hi]) {
  if (lo===hi) return "= "+lo;
  return hi===Number.MAX_SAFE_INTEGER?"≥ "+lo:lo+".."+hi;
}

export function integerLine(e,digest,edits,event) {
  const inputs=checkedInputRanges(e.inputRanges,digest);
  if (!inputs?.rows.length || inputs.totals.open || inputs.totals.conditional ||
      !same(inputs.callers.toSorted(),[...edits,event].sort()) ||
      !inputs.rows.every(x=>x.intervals?.length===1)) return;
  const fields=op=>inputs.rows.filter(x=>x.event===op)
    .map(x=>[x.field.slice(("event."+op+".").length),range(x.intervals[0])]);
  const rows=inputs.rows.filter(x=>x.event===null).map(x=>[x.field,range(x.intervals[0])]);
  if (edits.length) {
    const shared=fields(edits[0]);
    if (!shared.length || !edits.every(op=>same(fields(op),shared)) ||
        !shared.every(([field])=>/^\w+\.\w+$/.test(field))) return;
    rows.push(...shared);
  }
  const final=fields(event);
  if (final.length>=2 && final.every(([key,value])=>/^\w+$/.test(key) && value===final[0][1]))
    rows.push([event+" inputs",final[0][1]]);
  else for (const [field,value] of final) rows.push([event+"."+field,value]);
  const groups=new Map();
  for (const [field,value] of rows) {
    const base=field.slice(0,field.lastIndexOf(".")+1), key=JSON.stringify([base,value]);
    if (!groups.has(key)) groups.set(key,{base,value,names:[]});
    groups.get(key).names.push(field.slice(base.length));
  }
  const labels=[];
  for (const [base,group] of Map.groupBy([...groups.values()],x=>x.base)) {
    const parts=group.map(({names,value})=>names.join("/")+" "+value);
    labels.push(parts.length===1?base+parts[0]:base.slice(0,-1)+" ("+parts.join(", ")+")");
  }
  return "Safe integers · "+labels.join(" · ")+".";
}

// Match the complete public record to the stored copies and expressions.
// A different revision in the published view must not look like a lock.
export function publicLine(e,digest,opening,c) {
  const rows=checkedAnswers(e.readSafety,digest), [view]=rows;
  if (rows.length!==1 || e.readSafety.versions.length!==1 || view.arms.length!==2 ||
      !view.arms.some(x=>x.state===c.to && same(x.evidence.formula,{from:"saved"}))) return;
  const fields=view.arms.find(x=>x.state===opening.to)?.evidence.formula.record;
  const output=c.equations?.outputs.map(x=>x.field);
  if (!fields || output?.length!==4 || !output.includes(c.outcomes.field) || !output.includes(c.bands.field) ||
      !same(fields.map(x=>"saved."+x.name).sort(),[...output,...c.values.map(x=>x.field)].sort())) return;
  const zero=[], copies=new Set(), initial=new Set();
  let label;
  for (const {name,value} of fields) {
    const field="saved."+name;
    if (field===c.outcomes.field && typeof value.literal==="string") label=name+" = "+JSON.stringify(value.literal);
    else if (output.includes(field) && value.literal===0) zero.push(name);
    else {
      if (!value.from || !value.from.startsWith(field+".") ||
          !c.values.some(x=>x.field===field && same(x.value,{key:value.from}))) return;
      const path=value.from.slice(field.length+1), first=opening.values.find(x=>x.field===value.from);
      if (!/^\w+$/.test(path) || !Number.isSafeInteger(first?.value.literal)) return;
      copies.add(path);
      initial.add(first.value.literal);
    }
  }
  if (!label || zero.length!==3 || copies.size>1 || initial.size>1) return;
  const kept=copies.size?", each saved "+[...copies][0]+" (initially "+[...initial][0]+")":"";
  return view.view+" in "+opening.to+" · "+label+kept+", "+zero.join("/")+" = 0.";
}

// Normalize only a conjunction and its exact complement. A successful
// "not (different or different)" has the same meaning as two equalities.
export function publishTests(yes,no) {
  if (yes?.all && same(no,{otherwise:[yes.all]})) return yes.all;
  if (yes?.rule?.length!==1 || no?.rule?.length!==1) return;
  const [a]=yes.rule, [b]=no.rule;
  if (!same(a,["not",b]) && !same(b,["not",a])) return;
  function terms(x,negative=false) {
    if (!Array.isArray(x)) return;
    if (x[0]==="not" && x.length===2) return terms(x[1],!negative);
    if (x[0]===(negative?"or":"and") && x.length>=3) {
      const groups=x.slice(1).map(y=>terms(y,negative));
      return groups.every(Boolean)?groups.flat():undefined;
    }
    const [op,left,right]=x;
    const field=y=>y?.length===3 && y[0]==="field" && y[2]==="number";
    if (x.length!==3 || !field(left) || !field(right)) return;
    const cmp=negative?({"distinct":"==",">":"<=",">=":"<","<":">=","<=":">"})[op]:
      ({"=":"==",">":">",">=":">=","<":"<","<=":"<="})[op];
    if (cmp) return [{left:left[1],right:right[1],type:"number",op:cmp}];
  }
  return terms(a)?.sort((x,y)=>x.left<y.left?-1:x.left>y.left?1:0);
}
