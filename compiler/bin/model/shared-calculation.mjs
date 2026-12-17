// Keep source-sized calculations even when a helper returns several
// fields using the same intermediate results. A proposal may be wrong.
// Check the exported equations independently before publishing any of them.
import {formulaReader} from "./decision-formula.mjs";
import {evaluate,expressionTerm} from "./decision-rule.mjs";
import {show} from "./decision-formula-text.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

const identifier=x=>typeof x==="string" && /^[A-Za-z_]\w{0,39}$/.test(x) &&
  !["true","false","input","saved","start","next","now","let","and","or","not","if","else",
    "trunc","min","max"].includes(x);

// A source name is just a suggestion. Intern structurally equal nodes
// even when the checked projection has evaluated the expression twice.
export function formulaGraph(plan,h) {
  const seen=new Map(),keys=new Map(),nodes=[];
  function bind(id,read) {
    if (seen.has(id)) return seen.get(id);
    let x=read();
    if (Array.isArray(x) && !["field","node"].includes(x[0])) {
      const key=JSON.stringify(x);
      if (!keys.has(key)) {
        requireThat(nodes.length<512,"Too many intermediate results");
        keys.set(key,nodes.length);
        nodes.push({x});
      }
      x=["node",keys.get(key)];
    }
    if (x?.[0]==="node" && identifier(h.names?.[id])) nodes[x[1]].hint??=id;
    seen.set(id,x);
    return x;
  }
  return {nodes,reader:formulaReader(plan,h,{bind})};
}

function fresh(label,used) {
  requireThat(identifier(label),"Missing calculation name");
  let name=label;
  for (let n=2;used.has(name);n++) name=label+n;
  return name;
}

export function suggestEquations(plan,h,r,fields) {
  const {reader,nodes}=formulaGraph(plan,h), lets=[], bound=new Map(), names=new Set();
  const outputs=Object.entries(fields).map(([field,type])=>({field,type,formula:reader.term(r.updates[field])}));
  let fuel=1024;
  function expand(x,text=false) {
    requireThat(--fuel>0,"Shared calculation budget");
    if (x?.[0]==="node") {
      const i=x[1], node=nodes[i];
      if (!node.hint || text) return expand(node.x,text);
      if (!bound.has(i)) {
        const formula=expand(node.x);
        const name=fresh(h.names[node.hint],names);
        names.add(name);
        bound.set(i,name);
        lets.push({name,term:node.hint,formula});
      }
      return ["ref",bound.get(i)];
    }
    if (text && typeof x==="number") {
      requireThat(typeof plan.strings[x]==="string","Missing text choice");
      return plan.strings[x];
    }
    if (!Array.isArray(x) || x[0]==="field") return x;
    requireThat(!text || x[0]==="ite","Expected a choice of strings");
    return [x[0],...x.slice(1).map((v,i)=>expand(v,text && i!==0))];
  }
  for (const row of outputs) row.formula=expand(row.formula,row.type==="String");
  return {lets,outputs};
}

// Give every intermediate a fresh internal symbol. Never interpolate
// a display name. Check each step for overflow even if the original
// expression only needed it on some branches of this exit.
export function equationError(h,r,fields,strings,claim) {
  const {lets,outputs}=claim, bindings=new Map(),errors=[],terms=[];
  requireThat(same(Object.keys(claim).sort(),["lets","outputs"]) &&
    lets.length>0 && lets.length<=32 && outputs.length>0 && outputs.length<=16 &&
    same(Object.keys(fields).sort(),outputs.map(x=>x.field).sort()),"Incomplete calculation");
  const formula=x=>expressionTerm(h,x,strings,errors,{textChoice:true,bindings});
  for (const row of lets) {
    const {name,term:source,formula:x}=row;
    requireThat(/^t\d+$/.test(source) && name===fresh(h.names?.[source],bindings) && identifier(name) &&
      same(row,{name,term:source,formula:x}),"Changed calculation name");
    const [sort,term]=formula(x), local="calc"+bindings.size;
    requireThat(sort==="number","Expected an integer calculation");
    terms.push("(let (("+local+" "+term+")) ");
    bindings.set(name,[sort,local]);
    errors.push("(distinct "+source+" "+local+")");
  }
  for (const row of outputs) {
    const {field,type,formula:x}=row;
    requireThat(same(row,{field,type,formula:x}) && fields[field]===type && r.updates[field],"Changed calculated field");
    const [sort,term]=formula(x);
    requireThat(type==="String" ? sort==="string" : type==="Bool" ? sort==="boolean" :
      ["Int","Nat","Duration","Instant"].includes(type) && sort==="number","Wrong calculation type");
    errors.push("(distinct "+r.updates[field]+" "+term+")");
  }
  return terms.join("")+or(errors)+")".repeat(terms.length);
}

export function calculations(plan,h,r,cell,dest,check) {
  if (!cell.terminal || !cell.entered || cell.queue || cell.requests ||
      cell.tags || cell.options || h.from===null || !plan.callers.includes(h.event) ||
      !Object.keys(h.names??{}).length || Object.keys(h.slots).length || Object.keys(dest.slots).length) return;
  try {
    // Several already proved equations can repeat a long calculation.
    // Try sharing their definitions too. Fall back to just the missing
    // outputs if any previously known formula cannot be represented.
    const computed=cell.values.filter(x=>x.value.formula);
    const before=computed.map(x=>show(x.value.formula).length);
    const long=before.some(n=>n>100) || before.reduce((a,b)=>a+b,0)>320;
    if (!cell.unknown.length && !long) return;
    const alternatives=long ? [computed,[]] : [[]];
    for (const move of alternatives) {
      const keys=[...cell.unknown,...move.map(x=>x.field)];
      if (!keys.length) continue;
      try {
        const fields=Object.fromEntries(keys.sort().map(k=>[k,dest.shape[k]]));
        const proposal=suggestEquations(plan,h,r,fields);
        if (!cell.unknown.length && equationText(proposal).join(" ").length>=
            computed.map(x=>x.field+" = "+show(x.value.formula)).join(" ").length) continue;
        const bad=equationError(h,r,fields,plan.strings,proposal);
        if (check([and([r.when,bad])])[0]) continue;
        cell.values=cell.values.filter(x=>!move.includes(x));
        cell.equations=proposal;
        cell.unknown=[];
        return;
      } catch { /* Leave an already proved formula alone. */ }
    }
  } catch { /* Preserve the unresolved assignments. */ }
}

export function calculationMatches({lets,outputs},vars,result) {
  const bindings=new Map();
  for (const {name,formula} of lets) {
    const value=evaluate(formula,vars,bindings);
    if (!Number.isSafeInteger(value)) return false;
    bindings.set(name,value);
  }
  return outputs.every(({field,formula})=>{
    const actual=observed({saved:result},field);
    return actual!==undefined && actual===evaluate(formula,vars,bindings);
  });
}

export function equationText({lets,outputs}) {
  return [...lets.map(x=>"let "+x.name+" = "+show(x.formula)),
    ...outputs.map(x=>x.field.replace(/^saved/,"next")+" = "+show(x.formula))];
}
