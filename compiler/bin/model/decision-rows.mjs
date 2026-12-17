// Present all alternatives of a checked decision together. This module
// projects existing evidence. It never reconstructs behavior from samples.
import {assignmentText,duration,testText} from "./event-rule-text.mjs";
import {labeledCases,show} from "./decision-formula-text.mjs";

// A tag test can be compared to another test, as well as to a
// boolean literal. Do not read equality with false as presence.
function predicate(a) {
  const marker=x=>{
    if (x.endsWith(".#isSome")) return x.slice(0,-8)+" is present";
    const m=x.match(/^(.+)\.#is_(\w+)$/);
    if (m) return m[1]+" is "+m[2];
  };
  const l=marker(a.left),r=a.right && marker(a.right);
  if (!l && !r) return testText(a);
  if (!r && !a.right && typeof a.literal==="boolean" && ["==","!="].includes(a.op))
    return (a.op==="==")===a.literal ? l : "not ("+l+")";
  const term=(x,test)=>test?"("+test+")":x;
  return term(a.left,l)+(a.op==="=="?" = ":" ≠ ")+term(a.right??JSON.stringify(a.literal),r);
}

function simple(c) {
  if (c.condition?.all) return "if "+c.condition.all.map(predicate).join(" and ");
  if (c.condition?.otherwise) return "otherwise";
  if (!c.field) return "";
  if (c.flag!==undefined) return "if "+c.field+" = "+c.flag;
  return "if "+(c.lo===c.hi ? c.field+" = "+c.lo : c.lo+" ≤ "+c.field+" ≤ "+c.hi);
}

export function cases(cells) {
  return labeledCases(cells).map(([c,formula])=>[c,formula??simple(c)]);
}

function fields(c,compact) {
  c={...c,values:c.values.map(v=>v.field.includes(".#as_") ?
    {...v,field:v.field.replace(/\.#as_(\w+)/g,".as($1)")} : v)};
  // Suppress only exact copies through a stay. A re-entry to the same
  // state can reset fields, arm timers and replace outstanding work.
  if (c.entered!==false) return assignmentText(c,compact);
  return assignmentText({...c,
    values:c.values.filter(({field,value})=>field!==value.key || Object.keys(value).length!==1),
    options:c.options?.filter(({field,kind,from})=>kind!=="copy" || field!==from)},compact);
}

export function append(lines,text,indent="      ",between=" · ") {
  // Wrap only between whole phrases. Spaces inside quoted literals matter.
  const last=lines.at(-1);
  if (last && !text.includes("\n") && last.split("\n").at(-1).length+between.length+text.length<=115)
    lines[lines.length-1]+=between+text;
  else lines.push(indent+text);
}

export function arrow(name,when,to) {
  const lines=[name];
  if (!name.trim()) lines[0]=name+(when?" "+when:"");
  else if (when) append(lines,when,"      "," ");
  if (!lines[0]) lines[0]=" → "+to;
  else append(lines,to,"      → "," → ");
  return lines;
}

export function branches(name,claim,details) {
  const pad="   ";
  const lines=[];
  for (const [c,when] of cases(claim.cells)) {
    const to=(c.terminal?"finish in ":c.entered?"enter ":"stay in ")+c.to;
    const rows=arrow(lines.length?pad:name,when,to);
    if (c.arm) append(rows,"arm "+c.arm.event+" in "+duration(c.arm.delayMs));
    const push=(q,condition="")=>append(rows,"queue "+q.operation+" ("+q.kind+")"+condition);
    // A Writer can answer one waiting caller and issue the next
    // request in the same step. Preserve the source order of both.
    const resume=()=>{
      append(rows,"reply to "+c.reply.operation);
      for (const value of assignmentText(c.reply,!!claim.peer)) append(rows,value);
    };
    if (c.reply?.before===0) resume();
    if (c.queue) push(c.queue);
    for (const value of fields(c,!!claim.peer)) append(rows,value);
    for (const q of c.requests??[]) {
      push(q.queue??q,q.when?" if "+show(["and",...q.when]):"");
      for (const value of fields(q,!!claim.peer)) append(rows,value);
      if (q.unknown?.length) append(rows,"open fields "+q.unknown.join(", "));
    }
    if (c.reply?.before===1) resume();
    if (c.unknown.length) append(rows,"open fields "+c.unknown.join(", "));
    if (details) rows.push(...details(c).map(line=>"      "+line));
    lines.push(...rows);
  }
  return lines;
}

// Only insert a wrap at an existing separator outside a string literal.
// Refuse to rewrite anything the scanner cannot account for exactly.
export function wrap(line,limit=118) {
  const rows=[];
  for (const raw of line.split("\n")) {
    if (raw.length<=limit) {rows.push(raw);continue;}
    const text=raw.trimStart(),indent=raw.slice(0,raw.length-text.length);
    const words=text.match(/(?:[^\s"]|"(?:\\.|[^"\\])*")+/gu);
    if (!words || words.join(" ")!==text) {rows.push(raw);continue;}
    let pad=indent;
    while (words.length) {
      let width=pad.length-1,i=0,cut=0;
      while (i<words.length && (i===0 || width+1+words[i].length<=limit)) {
        if (width>limit/2 && ["·","|","and","or","→"].includes(words[i])) cut=i;
        width+=1+words[i++].length;
      }
      rows.push(pad+words.splice(0,i===words.length?i:cut||i).join(" "));
      pad=indent+"  ";
    }
  }
  return rows;
}
