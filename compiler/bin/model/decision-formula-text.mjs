// Keep the proved cells intact. An ordered label may omit a test only
// when every earlier case has to fail before this one can be selected.
import {shorterGuards} from "./guard-labels.mjs";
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
    const marker=a.endsWith(".#isSome");
    const text=marker ? a.slice(0,-8)+(negated ? " is absent" : " is present") : not+a.replace(".#Some",".value");
    return (marker || negated) && inside==="comparison" ? "("+text+")" : text;
  }
  if (op==="ref") return not+a;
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
    // Keep the test first. A payload can be read only in the branch
    // where it is present, and either branch may contain a partial sum.
    if (b===true && c===false) return show(a,negated,inside);
    if (b===false && c===true) return show(a,!negated,inside);
    if (b===false || b===true) return show([b?"or":"and",b?a:["not",a],c],negated,inside);
    if (c===false || c===true) return show([c?"or":"and",c?["not",a]:a,b],negated,inside);
    // A checked selection of either compared operand.
    if (Array.isArray(a) && ["<","<=",">",">="].includes(a[0]) && same(a[1],b) && same(a[2],c))
      return (a[0][0]==="<"?"min":"max")+"("+term(b)+", "+term(c)+")";
    if (Array.isArray(a) && ["<","<=",">",">="].includes(a[0]) && same(a[1],c) && same(a[2],b))
      return (a[0][0]==="<"?"max":"min")+"("+term(c)+", "+term(b)+")";
    if (Array.isArray(b) && Array.isArray(c) && compare[b[0]] && b[0]===c[0] && same(b[1],c[1])) {
      const text=term(b[1])+" "+(negated?inverse:compare)[b[0]]+" ("+show(b[2])+" if "+show(a)+", else "+show(c[2])+")";
      return inside==="term" || inside==="comparison" ? "("+text+")" : text;
    }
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
  function complete() {
    const tests=cells.map(c=>["and",...c.condition.rule]);
    const labels=tests.map(x=>"if "+show(x));
    // Keep short, independently readable rows. Try to factor a wide
    // table only when at least one of the guards already needs wrapping.
    if (cells.length>1 && labels.some(x=>x.length>120)) {
      const shorter=shorterGuards(tests);
      if (shorter) return cells.map((c,i)=>[c,shorter[i]===true ? "otherwise" :
        (i?"else if ":"if ")+show(shorter[i])]);
    }
    return cells.map((c,i)=>[c,labels[i]]);
  }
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
