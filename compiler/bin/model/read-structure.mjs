// Structural derivation for one entire generated view arm. Start with a
// validated state payload, never a candidate field answer. A checked
// result needs the whole shape, even when a caller asks for one member.
import {defineValues} from "../../../runtime/src/index.ts";
import {requireThat,same,wireKey} from "./load.mjs";
import {readFormula} from "./read-formula.mjs";
import {calculations,joined,kind} from "./read-calculations.mjs";

const exact=(keys,obj)=>same(keys.toSorted(),Object.keys(obj).sort());

export function readArm(layout,version,functions,{result},{state,binding,body}) {
  const {types}=layout,values=defineValues(types),math=calculations(state);
  const evidence={checks:0,reads:0,helpers:[],matches:[],joins:[],constants:[]};
  const input=layout.states[version][state];
  let fuel=1024;
  function budget() {
    requireThat(--fuel>=0,"Read expression or type limit");
  }
  // JSON round-trips finite trees of plain records, tagged alternatives
  // and primitive leaves. Do not silently assume a recursion or list bound,
  // even for a payload the view never uses. The dispatcher copies it first.
  function finite(type,depth=0) {
    budget();
    requireThat(depth<32,"Unbounded or deep read schema");
    if (type===null || kind(type)) return;
    const child=t=>finite(t,depth+1);
    if (typeof type==="string" && Object.hasOwn(types,type)) return child(types[type]);
    if (type[0]==="refined") return child(type[1]);
    const fields=type[0]==="record" ? type[1] : alternatives(type);
    for (const member of Object.values(fields)) child(member);
  }
  // Read through refinements on a validated input. On a constructed
  // result keep every refinement unless it is a validated copy.
  function shape(type,unwrap=false) {
    budget();
    if (typeof type==="string" && Object.hasOwn(types,type)) return shape(types[type],unwrap);
    if (unwrap && type?.[0]==="refined") return shape(type[1],true);
    return type;
  }
  function alternatives(type) {
    if (type?.[0]==="Option") return {None:null,Some:type[1]};
    if (type?.[0]==="Result") return {Ok:type[1],Err:type[2]};
    requireThat(type?.[0]==="variants","Unknown variant type");
    return type[1];
  }
  function saved(type,path) {
    requireThat(type!=null,"Missing payload");
    return {type,path};
  }
  function get(value,key) {
    evidence.reads++;
    if (value.fields?.has(key)) return value.fields.get(key);
    const type=shape(value.type,true);
    requireThat(value.path && type?.[0]==="record" && Object.hasOwn(type[1],key),"Missing member "+key);
    return saved(type[1][key],value.path+"."+key);
  }
  function scalar(x) {
    if (x.path) return math.input(x.path,shape(x.type,true));
    if (Object.hasOwn(x,"literal")) return math.term(x.literal);
    requireThat(x.expr,"Unsupported expression operand");
    return x.expr;
  }
  function word(x) {
    if (x.word) return x.word;
    if (typeof x.literal==="string") return {fixed:x.literal.length,paths:[]};
    if (x.path && shape(x.type,true)==="String") return {fixed:0,paths:[x.path]};
  }
  function validate(x,type,active) {
    budget();
    evidence.checks++;
    if (x.cases) {
      for (const value of x.cases) validate(value,type,active);
      return;
    }
    // This includes carrying the whole selected sum or refined record
    // without changing any member. State and view share defineValues.
    if (x.path && same(x.type,type)) return;
    const t=shape(type);
    if (Object.hasOwn(x,"literal")) {
      values.check(type,x.literal,"read constant");
      if (t[0]==="refined") evidence.constants.push({type,value:x.literal});
      return;
    }
    if (x.path && same(shape(x.type,true),t)) return;
    requireThat(t[0]!=="refined","Unproved refinement on a constructed read result or argument");
    if (t==="String" && word(x)) return;
    if (kind(t)) { math.check(scalar(x),active,t); return; }
    if (t[0]==="record") {
      requireThat(x.fields && exact([...x.fields.keys()],t[1]),"Incomplete read result");
      for (const [k,v] of x.fields) validate(v,t[1][k],active);
      return;
    }
    const tags=alternatives(t);
    requireThat(x.tag && Object.hasOwn(tags,x.tag) && (tags[x.tag]===null)===(x.payload===undefined),
      "Wrong return variant or payload");
    if (x.payload) validate(x.payload,tags[x.tag],active);
  }
  function read(expr,env,active) {
    budget();
    if (!Array.isArray(expr)) {
      requireThat(typeof expr==="string" || typeof expr==="boolean" || Number.isSafeInteger(expr),
        "Unsupported expression in a public read");
      return {literal:expr};
    }
    const [op,a,b,c]=expr;
    const at=x=>read(x,env,active);
    if (op==="var") {
      requireThat(env.has(a),"Unknown read binding "+a);
      return env.get(a);
    }
    if (op==="get") return get(at(a),wireKey(b));
    if (op==="record") {
      const fields=new Map(a.map(([k,x])=>[wireKey(k),at(x)]));
      requireThat(fields.size===a.length,"Repeated record field");
      return {fields};
    }
    if (op==="variant") return {tag:a,...(expr.length===3 && {payload:at(b)})};
    if (op==="let") {
      const local=new Map(env);
      for (const [k,v] of a) local.set(k,read(v,local,active));
      return read(b,local,active);
    }
    if (op==="match") {
      const v=at(a),tags=alternatives(shape(v.type,true));
      requireThat(v.path && exact(b.map(([tag])=>tag),tags),"Incomplete match on a stored variant");
      evidence.matches.push({path:v.path,tags:Object.keys(tags)});
      // Every alternative gets its own validated payload. No assertion
      // from one constructor restricts any other constructor.
      const cases=b.map(([tag,k,x])=>{
        const local=new Map(env);
        if (k) local.set(k,saved(tags[tag],v.path+".value"));
        return read(x,local,active);
      });
      return {cases,tags:b.map(([tag])=>tag),match:v.path};
    }
    if (op==="call") {
      const matches=functions.filter(f=>f.name===a),[f]=matches;
      requireThat(matches.length===1 && f.params.length===b.length,"Missing read helper "+a);
      const args=b.map(at),scope=new Map();
      for (const [i,[k,t]] of f.params.entries()) {
        validate(args[i],t,active);
        scope.set(k,args[i]);
      }
      requireThat(scope.size===b.length,"Repeated parameter");
      evidence.helpers.push(a);
      const value=read(f.body,scope,active);
      validate(value,f.result,active);
      return value;
    }
    // Arithmetic checks for arguments and discarded bindings are emitted
    // while evaluating them, including the guard for lazy branches.
    if (op==="ite" || op==="and" || op==="or") {
      const left=math.check(scalar(at(a)),active,"Bool");
      const branch=(x,yes)=>read(x,env,[...active,yes?left.text:"(not "+left.text+")"]);
      const parts=[op,left.expr,scalar(branch(b,op!=="or"))];
      if (op==="ite") parts.push(scalar(branch(c,false)));
      return math.check(parts,active);
    }
    const args=expr.slice(1).map(at);
    const left=op==="+" && word(args[0]);
    if (left) {
      const right=word(args[1]);
      requireThat(right,"Mixed text operand");
      const value=joined(state,left,right);
      evidence.joins.push(value);
      return {word:value,join:args};
    }
    return math.check([op,...args.map(scalar)],active);
  }
  finite(input);
  finite(result);
  const env=binding ? new Map([[binding,saved(input,"saved")]]) : new Map();
  const output=read(body,env,[]);
  validate(output,result,[]);
  const formula=readFormula(output,math.paths);
  if (formula) evidence.formula=formula;
  const {script,obligations}=math.finish();
  return {script,evidence:{...evidence,...obligations}};
}
