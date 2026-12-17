// A matching reply has passed its incoming exchange. No outgoing
// payload, guard, or successful commit is a premise of the denial test.
import {checkEarly} from "./early-input-run.mjs";
import {partitionError} from "./event-activations.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {launchValues} from "./event-multiple-admission.mjs";
import {requestPins} from "./event-requests.mjs";
import {valueAt} from "./event-values.mjs";
import {queueCertificate} from "./guard-queue.mjs";
import {cells} from "./guard-terms.mjs";
import {wordTable} from "./guard-words.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {argumentsOf} from "./remote-peer-proof.mjs";
import {payload,query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const no=t=>"(not "+t+")";
const limits={bytes:4<<20};

// Compare with the generated protocol as well as the compiler projection.
// Neither a missing leaf nor an unbound slot is a passing guard.
function wireFields(layout,role,shape,values) {
  const fields=shape?.[0]==="record" && !Object.keys(shape[1]).length ? new Map() : payload(layout,shape);
  requireThat(fields.size===values.size && [...fields].every(([k,t])=>values.get(role+k)?.type===t),
    "Incomplete follow-up "+role+" fields");
}

// Link only a Writer's current assignment. Its head can change after
// launch. Prove the relation across all earlier decisions, including
// retries and advances. Never assume this send or local answer commits.
function writerQueue(plan,h,p,checks) {
  const sends=h.routes.flatMap(r=>r.sends);
  const [check,extra]=checks.filter(c=>!c.reply && c.query?.queue && sends.some(s=>s.operation===c.operation));
  requireThat(check && !extra && check.query.queue===p.machine.local.operation,
    "Need a single assigned request operation");
  const {queue,before,header,assigned,remaining}=queueCertificate(plan,check,h);
  const init=plan.handlers.find(k=>k.from===null), fields=new Map(), after=new Map(), slots={};
  let script=header;
  for (const k of Object.keys(init.vars).filter(k=>k.startsWith("init."))) {
    const key=["queue",...k.split(".").slice(1).map(wireKey)].join(".");
    const type=init.shape[k]??init.slots[k];
    requireThat(queue[key] && type && !fields.has(key),"Missing assigned subject field");
    fields.set(key,{type,term:queue[key]});
    slots[key]=type;
    const empty=remaining[key]===undefined, term=empty?"unused"+after.size:remaining[key];
    if (empty) {
      requireThat(key.startsWith("queue.tail.#Some"),"Missing advanced queue projection");
      script+="(declare-const "+term+" "+(type==="Bool"?"Bool":"Int")+")\n";
    }
    after.set(key,{type,term});
  }
  return {fields:[],joins:[],incoming:[],before,script,expected:["sat","unsat"],tail:queue["queue.tail.#isSome"],
    assigned,assignment:{operation:assigned.operation,fields},remaining:{operation:assigned.operation,fields:after},
    trial:{...h,vars:{...h.vars,...queue},slots:{...h.slots,...slots}}};
}

function trial(h,launch,parts,sample,strings) {
  const {inputs,context,prior,index,active,commands}=sample;
  const r=h.routes[index], selected=active.map(i=>r.sends[i]);
  checkEarly(h.from===prior.tag && h.event===inputs.at(-1).event.kind &&
    same(selected.map(s=>s.operation),commands.map(c=>c.kind==="call"?c.operation:c.kind)),
    "Different follow-up requests in SQLite");
  const known=strings.length;
  const pins=requestPins(launch.trial??h,sample,strings,selected);
  const activation=and([r.when,...r.sends.map((s,i)=>active.includes(i)?s.when:no(s.when))]);
  const terms=["source"];
  if (launch.start) {
    const {init,atMs}=inputs[0];
    terms.push(requestPins(launch.start,{inputs:[{event:{},atMs}],prior:{},context:init},strings).all);
    for (const {field,present,value} of launch.fields) {
      const state={saved:prior.value};
      if (present && observed(state,present)===false) continue;
      const x=observed(state,field);
      checkEarly(x!==undefined && x===valueAt(value,{start:init,now:atMs}),"Different stored launch value");
    }
  }
  const passed=active.flatMap(i=>[parts[index][i].typed,parts[index][i].condition]);
  return "; SQLite exit "+index+" sites "+active.join(",")+" · additional atoms from "+known+" "+
    JSON.stringify(strings.slice(known))+"\n"+
    query(and([...terms,pins.all,activation,...passed]))+
    query(and([...terms,pins.decision,no(activation)]));
}

export function followupProof(plan,h,p,checks,samples) {
  const writer=p.machine.local?.role==="writer";
  requireThat(h.domain && h.valid && !h.ambient.bind && !h.ambient.cancel &&
    h.routes.length<=16 && h.routes.every(r=>r.when && (writer || !r.localReplies.length)),
    "Incomplete follow-up decision");
  const context=cells("context",plan.context,h.vars);
  wireFields(p.layout,"context",["record",p.layout.context],context);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const launch=writer?writerQueue(plan,h,p,checks):launchValues(plan,h);
  const {layout}=argumentsOf(p,h);
  const sites=[],active=[],failures=[],headers=[];
  let joined=false;
  const parts=h.routes.map((r,index)=>r.sends.map((s,position)=>{
    const {operation,line}=s, op=layout.operations[operation];
    const local=s.kind==="local" && p.machine.local?.role==="task" && operation===p.machine.local.operation;
    requireThat(sites.length<24 && (local ? op?.mode==="local" : ["read","write"].includes(op?.mode)) &&
      !Object.keys(s.slots).length && same(Object.keys(s.fields).sort(),Object.keys(s.shape).sort()),
      "Missing or unsupported request projection");
    wireFields(p.layout,"request",op.payload,cells("request",s.shape,s.fields));
    const advances=r.localReplies.length===1;
    const q=linkedRequest(checks,s,context,strings,sites.length,advances?launch.remaining:launch.assignment);
    const rules=p.layout.rules.filter(g=>!g.reply && g.operation===operation)
      .map(({name,line})=>({name,line}));
    const queued=p.layout.rules.some(g=>g.from && g.operation===operation);
    requireThat(q.linked.length===context.size+Object.keys(s.shape).length+
      (queued?launch.assignment.fields.size:0),"Missing request inputs");
    // Validation of a Writer decision skips the caller it is answering.
    // Prove there is a second caller here. Do not assume an advance
    // would commit, nor use its successful guard as a precondition.
    if (advances) {
      requireThat(queued && launch.tail && r.entered && same(r.localReplies,["true"]),
        "Conditional or unbound advance in a Writer decision");
      q.denied=or([no(launch.tail),q.denied]);
      q.condition=and([launch.tail,q.condition]);
    }
    const site={index,position,operation,line,rules,linked:q.linked,...local && {local:true},...advances && {advances}};
    sites.push(site);
    joined||=q.joined;
    headers.push("; "+JSON.stringify(site)+"\n"+q.header+
      q.repeated(launch.joins).map(t=>"(assert "+t+")\n").join(""));
    active.push(and([r.when,s.when]));
    failures.push(and([r.when,s.when,q.denied]));
    return q;
  }));
  requireThat(sites.some(s=>s.rules.length),"No guarded follow-up requests");
  const script=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; "+JSON.stringify({vars:h.vars,strings})+"\n"+launch.script+
    "; Missing or overlapping exit after admission?\n"+query(partitionError(h))+
    (joined?wordTable(strings):"")+headers.join("")+
    "(define-fun source () Bool "+and([h.domain,h.valid,launch.before])+")\n"+
    "; Each send possible? Can any active request fail its payload checks or guards?\n"+
    active.map(t=>query(and(["source",t]))).join("")+query(and(["source",or(failures)]));
  const expected=[...launch.expected,"unsat",...sites.map(()=>"sat"),"unsat"];
  const result=solve(script,limits).split("\n");
  requireThat(result.length===expected.length && result.every(x=>x==="sat" || x==="unsat"),
    "Incomplete follow-up proof");
  requireThat(same(result.slice(0,launch.expected.length),launch.expected),
    writer?"Could not preserve assigned subjects on all Writer decisions":
      "Could not preserve stored launch values on all incoming routes");
  requireThat(result[launch.expected.length]==="unsat","Unresolved reply exits");
  requireThat(result.at(-1)==="unsat","The projection permits a failed payload check or guard");
  requireThat(same(result,expected) && sites.every(s=>samples.some(e=>e.index===s.index && e.active.includes(s.position))),
    "Missing an active SQLite example for a follow-up site");
  const text=script+samples.map(e=>trial(h,launch,parts,e,[...strings])).join("");
  expected.push(...samples.flatMap(()=>["sat","unsat"]));
  checkEarly(same(solve(text,limits).split("\n"),expected),"SQLite disagrees with follow-up admission");
  return {sites,fields:launch.fields,incoming:launch.incoming,assigned:launch.assigned,text,expected};
}
