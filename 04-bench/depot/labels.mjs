import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gamma} from "../automatic/choice-cases.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {eventRules,checkedRules} from "../../compiler/bin/model/event-replay.mjs";
import {labeledCases} from "../../compiler/bin/model/decision-formula-text.mjs";

// Standalone recognizer for the logic actually printed in this experiment.
// Fail on any unfamiliar label. Do not reuse the renderer to decode it.
function decode(text,fields) {
  if(text==="otherwise") return true;
  assert.match(text,/^(else )?if /);
  text=text.replace(/^(else )?if /,"");
  const tokens=text.match(/[A-Za-z_][\w.]*|\d+|[()<>≤≥=≠+−×]/g)??[];
  assert.equal(tokens.join(""),text.replace(/\s/g,""));
  let i=0;
  const next=()=>tokens[i++];
  const take=x=>tokens[i]===x && ++i;
  function value(){
    if(take("(")){ const x=or(); assert(take(")")); return x; }
    if(take("not")) return ["not",value()];
    if(take("true"))return true;
    if(take("false"))return false;
    const k=next();
    if(/^\d+$/.test(k)) return +k;
    if(take("is")){
      const key=k+".#isSome";
      assert.equal(fields.get(key),"boolean");
      const field=["field",key,"boolean"];
      if(take("present"))return field;
      assert(take("absent")); return ["not",field];
    }
    const path=fields.has(k)?k:k.replace(".value",".#Some");
    assert(fields.has(path),k);
    return ["field",path,fields.get(path)];
  }
  const chain=(fn,ops)=>()=>{
    let x=fn();
    while(Object.hasOwn(ops,tokens[i]))x=[ops[next()],x,fn()];
    return x;
  };
  const mult=chain(value,{"×":"*"});
  const add=chain(mult,{"+":"+","−":"-"});
  const compare=chain(add,{"=":"=","≠":"distinct","<":"<",">":">","≤":"<=","≥":">="});
  const and=chain(compare,{and:"and"}),or=chain(and,{or:"or"});
  const result=or(); assert.equal(i,tokens.length,text);return result;
}

// Each term has a separate definedness condition. A missing leaf is not
// false. A payload read additionally requires the option to be present.
// Arithmetic is checked on each visited step. No bounds on the number
// of values per field, no constraints from program reachability.
const term=(op,...xs)=>"("+op+" "+xs.join(" ")+")";
const and=(...xs)=>term("and",...xs),or=(...xs)=>term("or",...xs),not=x=>term("not",x);
const eq=(x,y)=>term("=",x,y);
function record(rule,fields){
 if(!Array.isArray(rule))return;
 const [op,a,b]=rule;
 if(op==="field"){ if(fields.has(a))assert.equal(fields.get(a),b); fields.set(a,b); }
 else rule.slice(1).forEach(x=>record(x,fields));
}
function verify(cells,change) {
 const text=[];
 const now=labeledCases(cells).map(([c,f])=>[cells.indexOf(c),f]);
 if(change){
   const [i,before,after]=change;
   assert(now[i][1].includes(before));
   now[i][1]=now[i][1].replace(before,after);
 }
 const tests=cells.map(c=>["and",...c.condition.rule]);
 const fields=new Map();
 tests.forEach(t=>record(t,fields));
 const cases=now.map(([i,f],j)=>{ assert.equal(i,j); assert.match(f,j===0?/^if /:/^(else if |otherwise$)/);return decode(f,fields); });
 const id=k=>"x"+[...fields.keys()].indexOf(k);
 const valid=k=>id(k)+"_valid";
 text.push("(reset)");
 for(const [key,sort] of fields) {
   text.push("(declare-const "+id(key)+" "+({boolean:"Bool",number:"Int",string:"String"})[sort]+")",
     "(declare-const "+valid(key)+" Bool)");
 }
 function emit(x) {
   if(typeof x==="boolean" || Number.isSafeInteger(x))return [String(x),"true"];
   assert(Array.isArray(x));
   const [op,a,b,c]=x;
   if(op==="field") {
     if(a.includes(".#Some")) {
       const marker=a.split(".#Some")[0]+".#isSome";
       assert.equal(fields.get(marker),"boolean");
       return [id(a),and(valid(a),valid(marker),id(marker))];
     }
     return [id(a),valid(a)];
   }
   if(op==="and"||op==="or") {
     const ps=x.slice(1).map(emit),gate=op==="and" ? and:or;
     const val=gate(...ps.map(([v])=>v));
     const ok=and(...ps.map(([,def],i)=>i===0?def:
       term("=>",and(...ps.slice(0,i).map(([v])=>op==="and"?v:not(v))),def)));
     return [val,ok];
   }
   const [u,m]=emit(a);
   if(op==="not")return [not(u),m];
   const [v,n]=emit(b);
   if(op==="ite") { const [w,o]=emit(c);return [term("ite",u,v,w),and(m,term("ite",u,n,o))]; }
   assert(["=","distinct","<","<=",">",">=","+","-","*"].includes(op));
   const z=term(op,u,v);
   const ok=["+","-","*"].includes(op)?and(m,n,term("<=","(- 9007199254740991)",z,"9007199254740991")):and(m,n);
   return [z,ok];
 }
 let reach="true";
 for(const [i,source] of tests.entries()){
   const [orig,defined]=emit(source),[label,valid]=emit(cases[i]);
   const take=and(defined,orig),select=and(reach,valid,label);
   const query=or(not(eq(take,select)),and(reach,not(eq(defined,valid))));
   text.push("(push)","(assert "+take+")","(check-sat)","(pop)",
    "(push)","(assert "+query+")","(check-sat)","(pop)");
   reach=and(reach,valid,not(label));
 }
 const output=execFileSync("z3",["-in"],{encoding:"utf8",input:text.join("\n")+"\n",timeout:15000});
 const answers=output.trim().split(/\s+/);
 assert.equal(answers.length,2*tests.length);
 for (const [i,x] of answers.entries()) {
   if(i%2===0) assert.equal(x,"sat","empty row "+i/2);
   else assert(["sat","unsat"].includes(x),x);
 }
 const differs=answers.some((x,i)=>i%2 && x==="sat");
 assert.equal(differs,!!change,JSON.stringify(change??now));
 return now.reduce((n,[,label])=>n+label.length,0);
}

// Recheck the seven printed guards independently, including controls
// where the text alone changes while the executable and proof stay put.
const edits=[
 [0,"≠","="],
 [1,"or","and"],
 [2,"absent","present"],
 [3,"saved.second.value.units","saved.first.units"],
 [5,">","≥"]
];
const all=process.argv.includes("--edits");
const packet=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"replay.mjs"),"packet"]));
const dir=mkdtempSync(join(tmpdir(),"depot-guards-"));
try {
 let labels=0,chars=0;
 for(const [name,source] of Object.entries(packet)) {
   if(!name.endsWith(".gamma") || (!all && name!=="baseline.gamma")) continue;
   const file=join(dir,name);
   writeFileSync(file,source);
   const {digest}=inductionPlan(gamma,file);
   const r=await eventRules(gamma,file,digest,undefined,{direct:true});
   const row=checkedRules(r,digest,{direct:true}).find(x=>x.state==="Recount" && x.event==="Counted");
   const {cells}=row.claim;
   assert.equal(cells.length,7);
   chars+=verify(cells);
   labels+=cells.length;
   if(name==="baseline.gamma") for (const change of edits) verify(cells,change);
 }
 assert.equal(labels,all?147:7);
 console.log(labels,"guard labels matched,",chars,"characters,",edits.length,"changes rejected");
} finally {rmSync(dir,{recursive:true,force:true});}
