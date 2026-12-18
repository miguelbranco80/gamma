// Ask what the terminal number says about a write, even when BOTH
// deliveries return the same answer. A sample can suggest an offset.
// No sample, delivery rule or expected receipt restricts the proof.
import {inductRelations,relationCertificate} from "./induction.mjs";
import {and,invariant,numeric,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {activePayload} from "./prerequisites.mjs";
import {count,limit,memory,receiptModel} from "./receipt-origin-model.mjs";
import {query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const cap={pairs:16,routes:8,shifts:4};
const not=x=>"(not "+x+")";
const byEvent=s=>s.h.event;
const cells=({r})=>r.views.fields;

// The direct and recovered commits provide candidates, including a
// possible floor at zero. Compare as mathematical integers, even when
// subtraction itself would overflow a Gamma expression.
function hypotheses(values) {
  const differences=values.flatMap(({sent,display})=>display.flatMap(n=>
    Number.isSafeInteger(n) && n!==sent ? [String(BigInt(n)-BigInt(sent))]:[]));
  const results=[];
  for (const shift of [...new Set(differences)].slice(0,cap.shifts)) {
    results.push({shift});
    if (BigInt(shift)<0n) results.push({shift,floor:0});
  }
  return results;
}

function prediction(sent,{shift,floor}) {
  const x=BigInt(shift);
  const raw=x<0n?"(- "+sent+" "+(-x)+")":"(+ "+sent+" "+x+")";
  return floor===0?"(ite (< "+raw+" 0) 0 "+raw+")":raw;
}

function questions(steps,field,answers) {
  const some=f=>or(steps.map(s=>and([s.id,f(s)])));
  const tests={
    possible:some(()=>"true"),
    many:some(s=>or([wrong(s.pre[count],"1"),wrong(s.post[count],"1")])),
    missing:some(s=>not(s.active)),
    below:some(s=>and([s.active,"(< "+s.view+" "+field+")"])),
    above:some(s=>and([s.active,"(> "+s.view+" "+field+")"]))
  };
  for (const [i,a] of answers.entries())
    tests["except"+i]=some(s=>and([s.active,wrong(s.view,prediction(field,a))]));
  return Object.entries(tests).map(([label,test])=>"; "+label+"\n"+query(test)).join("");
}

function conclusions(rows,expected) {
  requireThat(same(expected.slice(0,2),["sat","unsat"]) &&
    expected.every(x=>x==="sat" || x==="unsat"),"Incomplete terminal proof");
  let i=2;
  const excluded=()=>expected[i++]==="unsat";
  for (const row of rows) {
    const answers=hypotheses(row.samples);
    for (const q of row.groups) {
      const possible=!excluded(),one=excluded(),shown=excluded(),below=excluded(),above=excluded();
      const proved=answers.filter(excluded);
      // Any conclusion requires one prior queue on every path in this
      // group, plus a number. Never read an unconstrained memory cell.
      if (possible && one && shown) {
        const formula=below && above ? {shift:"0"} : proved[0];
        q.proved={below,above,...(formula && {formula})};
      }
    }
  }
  requireThat(i===expected.length,"Missing terminal checks");
  return rows;
}

export function checkedConclusions({proof,rows}) {
  const base=rows.map(r=>({...r,groups:r.groups.map(({proved,...q})=>q)}));
  return same(rows,conclusions(base,proof.expected));
}

export function terminalProof(plan,p,operation,tag,pairs) {
  const model=receiptModel(plan,p,operation);
  const {states,header,fields,sites}=model;
  const paths=model.steps.filter(s=>s.r.to===tag);
  requireThat(p.machine.terminalTags.has(tag) && paths.length && paths.every(s=>s.r.entered && s.r.views),
    "Missing terminal decisions");
  const outputs=Object.keys(paths[0].r.views.shape).filter(k=>k.split(".").every(x=>!x.startsWith("#") || x==="#Some") && paths.every(s=>
    numeric(s.r.views.shape[k]) && cells(s)[k] && activePayload(cells(s),[k],"true")!=="false"));
  const rows=[];
  for (const [i,{key:sent,type}] of fields.entries()) if (numeric(type)) for (const view of outputs) {
    const samples=pairs.map(({write,direct,recovered,loss})=>({
      loss,sent:observed({sent:write.payload},sent),display:[direct,recovered].map(end=>observed(end.views,view)??null)
    }));
    requireThat(samples.every(s=>Number.isSafeInteger(s.sent) &&
      s.display.every(x=>x===null || Number.isSafeInteger(x))),"Different numeric fields");
    if (!samples.some(s=>s.display.some(Number.isSafeInteger))) continue;
    requireThat(rows.length<cap.pairs,"Too many terminal comparisons");
    rows.push({sent,view,index:i,samples,groups:[]});
  }
  if (!rows.length) return;
  const {proof:initial,stats}=inductRelations(model);
  const certificate=relationCertificate(model);
  requireThat(certificate.startsWith(header) && hash(certificate)===initial.digest,"Changed receipt induction");
  let script=header+"(push 1)\n"+certificate.slice(header.length)+"(pop 1)\n";
  for (const {id,h,r,guard,pre} of paths) script+="; "+(h.event??"init")+" at L"+r.line+"\n"+
    "(define-fun "+id+" () Bool "+and([guard,invariant(states.get(h.from),pre)])+")\n";
  for (const row of rows) {
    const {sent,view,index,samples}=row;
    const steps=paths.map(s=>({...s,active:activePayload(cells(s),[view],"true"),view:cells(s)[view]}));
    const add=(event,steps)=>{
      script+="; "+tag+" via "+(event??"every entry")+" · "+view+" compared with "+sent+"\n"+
        questions(steps,memory(index),hypotheses(samples));
      row.groups.push(event ? {event} : {});
    };
    add(null,steps);
    const groups=Map.groupBy(steps,byEvent);
    if (groups.size>1 && groups.size<=cap.routes)
      for (const [event,group] of groups) if (event && pairs.some(p=>p.events.includes(event))) add(event,group);
    requireThat(script.length<=limit.bytes,"Oversized terminal proof");
  }
  const expected=solve(script,limit).split("\n");
  return {operation,tag,sites,rows:conclusions(rows,expected),stats,script,
    proof:{expected,digest:hash(script),solver:initial.solver}};
}
