// A word is an ordered sequence of UTF-16 units. TextAssembly.lean
// checks regrouping, the empty word and removal of one known end.
// Two unknown parts can still spell the same word in different ways.
import {requireThat} from "./load.mjs";
import {rename} from "./source-prefix.mjs";

const join=(a,b)=>"(joinText "+a+" "+b+")";
const eq=(out,t)=>"(assert (= "+out+" "+t+"))\n";

// Keep every original equality. In addition, make an alternative
// parenthesization explicit. Bound the expansion of reused subexpressions
// such as a+a, b+b, ... independently of the raw proof budget.
export function regroup(plan) {
  const empty=plan.strings?.indexOf("")??-1;
  const parts=new Map(),facts=[];
  const words=k=>empty>=0 && k===String(empty)?[]:parts.get(k)??[k];
  let bytes=0;
  for (const [out,a,b] of plan.joins??[]) {
    const pieces=[...words(a),...words(b)];
    if (pieces.length>64) continue;
    parts.set(out,pieces);
    const flat=pieces.length?pieces.reduceRight((tail,x)=>join(x,tail)):String(empty);
    if (flat===join(a,b)) continue;
    const line=eq(out,flat);
    if ((bytes+=line.length)>65536) break;
    facts.push(line);
  }
  return facts.join("");
}

export function textEquations(plan,copies,maxBytes) {
  if (!plan.joins?.length) return "";
  let body="(declare-fun joinText (Int Int) Int)\n"+
    "(declare-fun beforeSuffix (Int Int) Int)\n(declare-fun afterPrefix (Int Int) Int)\n";
  for (const [result,a,b] of plan.joins) {
    const facts=eq(result,join(a,b))+eq(a,"(beforeSuffix "+result+" "+b+")")+
      eq(b,"(afterPrefix "+result+" "+a+")");
    for (let i=0;i<copies;i++) body+=rename(facts,i);
    requireThat(body.length<=maxBytes,"Too many text expressions");
  }
  const extra=regroup(plan);
  if (extra) for (let i=0;i<copies;i++) body+=rename(extra,i);
  requireThat(body.length<=maxBytes,"Too many text expressions");
  return body;
}
