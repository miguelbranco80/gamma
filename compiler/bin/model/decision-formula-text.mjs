// Render full formulas unless each preceding test is visibly negated in
// every remaining row. Keep the proved cells and their order intact.
import {same} from "./load.mjs";

const compare={"=":"=",distinct:"≠",">":">","<":"<",">=":"≥","<=":"≤"};
const inverse={"=":"≠",distinct:"=",">":"≤","<":"≥",">=":"<","<=":">"};
const math={"+":"+","-":"−","*":"×"};

export function show(x,negated=false,inside="") {
  const not=negated ? "not " : "";
  if (!Array.isArray(x)) return typeof x==="boolean" ? String(x!==negated) : JSON.stringify(x);
  const [op,a,b,c]=x;
  const term=v=>show(v,false,"term");
  if (op==="field") {
    if (a.endsWith(".#isSome")) return a.slice(0,-8)+(negated ? " is absent" : " is present");
    return not+a.replace(".#Some",".value");
  }
  if (op==="word") return b.map(term).join(" + ");
  if (op==="not") return show(a,!negated,inside);
  if (op==="and" || op==="or") {
    const name=negated ? (op==="and" ? "or" : "and") : op;
    const text=x.slice(1).map(v=>show(v,negated,name)).reduce((prev,next)=>{
      // Wrap only between whole operands. A literal can itself contain
      // whitespace or words such as "and".
      const width=prev.split("\n").at(-1).length+next.split("\n")[0].length+name.length+2;
      return prev+(width>120 ? "\n        " : " ")+name+" "+next;
    });
    return inside && inside!==name ? "("+text+")" : text;
  }
  if (op==="ite") {
    // A checked selection of either compared operand.
    if (Array.isArray(a) && ["<","<=",">",">="].includes(a[0]) && same(a[1],b) && same(a[2],c))
      return (a[0][0]==="<"?"min":"max")+"("+term(b)+", "+term(c)+")";
    if (Array.isArray(a) && ["<","<=",">",">="].includes(a[0]) && same(a[1],c) && same(a[2],b))
      return (a[0][0]==="<"?"max":"min")+"("+term(c)+", "+term(b)+")";
    if (Array.isArray(b) && Array.isArray(c) && compare[b[0]] && b[0]===c[0] && same(b[1],c[1]))
      return term(b[1])+" "+(negated?inverse:compare)[b[0]]+" ("+show(b[2])+" if "+show(a)+", else "+show(c[2])+")";
    return not+"("+show(b)+" if "+show(a)+", else "+show(c)+")";
  }
  if (op==="/") return "trunc("+term(a)+" / "+term(b)+")";
  if (math[op]) {
    const text=term(a)+" "+math[op]+" "+term(b);
    return inside==="term" ? "("+text+")" : text;
  }
  const text=show(a,false,"comparison")+" "+(negated?inverse:compare)[op]+" "+show(b,false,"comparison");
  return inside==="term" || inside==="comparison" ? "("+text+")" : text;
}

const complement=(a,b)=>same(a,["not",b]) || same(b,["not",a]);

// These are only display labels. The solver and the independent replay
// always check each cell in isolation, with its full list of conditions.
export function labeledCases(cells) {
  if (!cells.some(c=>c.condition?.rule)) return cells.map(c=>[c]);
  const complete=()=>cells.map(c=>[c,"if "+show(["and",...c.condition.rule])]);
  const remaining=cells.map(c=>({c,path:c.condition.rule}));
  const ordered=[];
  while (remaining.length>1) {
    const first=r=>r.path.length===1 && remaining.every(s=>s===r || complement(r.path[0],s.path[0]));
    let i=remaining.findIndex(first);
    if (i===0 && remaining[0].path[0][0]==="not" && first(remaining[1])) i=1;
    if (i<0) return complete();
    const [{c,path}]=remaining.splice(i,1);
    ordered.push([c,(ordered.length?"else if ":"if ")+show(path[0])]);
    for (const r of remaining) r.path=r.path.slice(1);
  }
  if (remaining[0].path.length) return complete();
  return [...ordered,[remaining[0].c,"otherwise"]];
}
