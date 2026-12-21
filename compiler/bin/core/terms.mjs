// Interpret the compiler's checked expression tree. Claims use unbounded
// arithmetic. Code using the same operators also owes a range proof.
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { quotient,safe } from "./integers.mjs";
import { choose, not } from "./graph.mjs";

const arithmetic = new Set(["+","-","*","/"]);
const operations = new Map([["==","="],["!=","distinct"],["&&","and"],["||","or"],
  ...["<",">","<=",">=",...arithmetic].map(op=>[op,op])]);

export function scalar(value,type,line) {
  requireThat(value?.type===type && typeof value.term==="string","Expected "+type+" at L"+line);
  return value.term;
}

function conditional(c,x,y,line) {
  requireThat(x.type===y.type,"Conditional branches have different types at L"+line);
  if (x.type==="record") return {type:x.type,
    field:key=>conditional(c,x.field(key),y.field(key),line)};
  if (x.type==="List") return list(choose(c,x.term,y.term),choose(c,x.length,y.length));
  return {type:x.type,term:choose(c,x.term,y.term)};
}

export function list(term,length) {
  return {type:"List",term,length,field(key) {
    requireThat(key==="length","Unknown list property");
    return {type:"Int",term:length};
  }};
}

const range = (i,lo,hi)=>"(and (<= "+lo+" "+i+") (< "+i+" "+hi+"))";
export function every(i,lo,hi,body) {
  return "(forall (("+i+" Int)) (=> "+range(i,lo,hi)+" "+body+"))";
}

export function term(expr,env,context,guard="true") {
  const [line,kind,a,b,c] = expr;
  const read = (node,when=guard)=>term(node,env,context,when);
  const bool = node=>scalar(read(node),"Bool",line);
  const number = value=>({type:"Int",term:value});
  const truth = value=>({type:"Bool",term:value});
  function computed(value) {
    if (context.executable) context.check("arithmetic",line,guard,safe(value));
    return number(value);
  }
  switch (kind) {
    case "name":
      requireThat(env.has(a),"Unknown check input "+a+" at L"+line);
      return env.get(a);
    case "field": {
      const value = read(a);
      requireThat(value.field,"Cannot read "+b+" at L"+line);
      return value.field(b);
    }
    case "index": {
      const xs = read(a), i = scalar(read(b),"Int",line);
      requireThat(xs.type==="List","Expected list at L"+line);
      context.check("bounds",line,guard,range(i,"0",xs.length));
      return number("(select "+xs.term+" "+i+")");
    }
    case "sorted": {
      const xs = read(a), i = context.fresh(), j = context.fresh();
      requireThat(xs.type==="List","Expected list at L"+line);
      return truth(every(i,"0",xs.length,every(j,i,xs.length,
        "(<= (select "+xs.term+" "+i+") (select "+xs.term+" "+j+"))")));
    }
    case "forall": {
      requireThat(!context.executable,"Proof-only range at L"+line);
      const i = context.fresh();
      const lo = scalar(read(b),"Int",line), hi = scalar(read(c),"Int",line);
      const body = term(expr[5],new Map(env).set(a,number(i)),{...context,
        check(kind,line,path,good) {
          context.check(kind,line,guard,every(i,lo,hi,"(=> "+path+" "+good+")"));
        }});
      return truth(every(i,lo,hi,scalar(body,"Bool",line)));
    }
    case "int":
      requireThat(/^\d+$/.test(a),"Invalid integer at L"+line);
      return number(a);
    case "bool": return truth(String(a));
    case "text": {
      const words = context.words;
      requireThat(words,"Unsupported text at L"+line);
      if (!words.has(a)) words.set(a,words.size);
      return {type:"String",term:String(words.get(a))};
    }
    case "if": {
      const cond = bool(a);
      return conditional(cond,read(b,and([guard,cond])),read(c,and([guard,not(cond)])),line);
    }
    case "let": {
      const local = new Map(env);
      for (const [name,value] of a) local.set(name,term(value,local,context,guard));
      return term(b,local,context,guard);
    }
    case "unary":
      if (a==="!") return truth(not(bool(b)));
      requireThat(a==="-","Unsupported unary operator at L"+line);
      return computed("(- "+scalar(read(b),"Int",line)+")");
    case "binary": {
      const op = operations.get(a);
      requireThat(op,"Unsupported check operator "+a+" at L"+line);
      const left = read(b);
      const right = read(c,a==="&&" ? and([guard,left.term]) :
        a==="||" ? and([guard,not(left.term)]) : guard);
      const type = a==="==" || a==="!=" ? left.type : a==="&&" || a==="||" ? "Bool" : "Int";
      requireThat(["Int","Bool","String"].includes(type),"Compare individual fields at L"+line);
      const x = scalar(left,type,line), y = scalar(right,type,line);
      if (a==="/") {
        requireThat(context.check,"Division requires an explicit definedness check at L"+line);
        context.check("division",line,guard,"(distinct "+y+" 0)");
        return computed(quotient(x,y));
      }
      const value = "("+op+" "+x+" "+y+")";
      return arithmetic.has(a) ? computed(value) : truth(value);
    }
    default: throw Error("Unsupported proof expression at L"+line);
  }
}
