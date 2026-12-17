// A shared record type suggests an experiment. Keep
// the surrounding reply, issued request and prefix fixed. Only report a
// field that preserves the exit alongside a control that changes it.
import {sameValue as same} from "../../../runtime/src/index.ts";
import {CoverageError} from "./decision-coverage.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {hash,requireThat,wireKey} from "./load.mjs";
import {change} from "./receipt-run.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {checkPair,checkRun,edited,get,limits,outcome,pathFor,replay,trace,vars,withValue} from "./reply-contrasts-run.mjs";
import {leaves,named} from "./whole-record.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const path=k=>k.split(".").map(wireKey).join(".");
const strings=x=>typeof x==="string"?[x]:x && typeof x==="object"?Object.values(x).flatMap(strings):[];
const includes=(x,k)=>k===x || k.startsWith(x+".");

// Inspect checked comparisons only. A literal occurring elsewhere in a
// formula cannot serve as evidence that two fields are compared.
function comparisons(claim) {
  const used=new Set(), peers=new Map();
  function mark(k) {
    if (typeof k==="string" && includes("input",k)) used.add(path(k));
  }
  function pair(a,b) {
    if (typeof a==="string" && includes("input",a) && /^(saved|start)(\.|$)/.test(b))
      peers.set(path(a),path(b));
  }
  function walk(x) {
    if (!x || typeof x!=="object") return;
    if (x[0]==="field") mark(x[1]);
    mark(x.left); mark(x.right);
    if (x.op==="==" || x.op==="!=") { pair(x.left,x.right); pair(x.right,x.left); }
    if (["=","distinct"].includes(x[0]) && x[1]?.[0]==="field" && x[2]?.[0]==="field") {
      pair(x[1][1],x[2][1]); pair(x[2][1],x[1][1]);
    }
    for (const child of Object.values(x)) walk(child);
  }
  for (const c of claim.cells) walk(c.condition);
  return {used,peers};
}

function* prompts(p,rule) {
  const [operation,tag]=rule.event.split("::"), {layout,machine}=p;
  const op=layout.operations[operation], type=op.replies[tag];
  if (!type || rule.claim.peer || rule.claim.cells.length<2) return;
  const {used,peers}=comparisons(rule.claim);
  if (type==="String" && peers.has("input")) {
    yield {kind:"scalar",field:"input",against:peers.get("input"),parts:["input"]};
    return;
  }
  const request=named(layout,op.payload,"request");
  const saved=named(layout,layout.states[machine.version][rule.state],"saved");
  let shared=false;
  for (const [record,field] of named(layout,type,"input")) {
    const against=request.get(record)??saved.get(record);
    if (!field || !against) continue;
    const parts=[...leaves(layout,record).keys()].map(k=>field+"."+k);
    if (parts.length<2 || parts.length>limits.fields) continue;
    shared=true;
    yield {kind:"record",record,field,against,parts};
  }
  if (shared || !peers.size) return;
  // A lone text coordinate outside the checked tests may still change
  // the saved record. Do not infer a corresponding request field from
  // spelling or a coincidentally equal example.
  const fields=[...leaves(layout,type)].filter(([,t])=>t==="String").map(([k])=>"input."+k);
  const free=fields.filter(k=>!used.has(k));
  const anchors=fields.filter(k=>peers.has(k)).map(k=>[k,peers.get(k)]);
  if (free.length===1 && anchors.length && fields.length<=limits.fields)
    yield {kind:"coordinate",field:free[0],anchors,parts:[free[0],...anchors.map(([k])=>k)]};
}

function* seeds(rule,rules) {
  for (const {inputs} of rule.examples) yield {inputs};
  const seen=new Set();
  for (const r of rules) for (const {inputs} of r.examples) for (let i=1;i<inputs.length-1;i++) {
    const alarm=inputs[i+1];
    if (inputs[i].event.kind!==rule.event || !alarm.event.timerId) continue;
    const seed={inputs:inputs.slice(0,i+1),alarm}, key=JSON.stringify(seed);
    if (!seen.has(key)) { seen.add(key); yield seed; }
  }
}

// Rebuild a prefix with a fresh launch value. Identify exactly one
// changed request leaf by comparing actual command bodies, then hold
// that new request fixed across every answer in this group.
function* coordinates(p,rule,seed,prompt,stats,gaps) {
  const old=pathFor(p,rule,seed,stats,gaps);
  if (!old) return;
  const {inputs}=seed, [start]=inputs;
  const present=new Set(strings([inputs,old.source.payload]));
  const value=["probe-1","probe-2","probe-3"].find(x=>!present.has(x));
  if (!value) return;
  const candidates=new Map();
  for (const k of Object.keys(start.init).slice(0,limits.fields)) {
    if (k===p.key || typeof start.init[k]!=="string") continue;
    const changed=inputs.with(0,withValue(start,"init."+k,value));
    const prefix=trace(p,changed.slice(0,-1),stats,gaps);
    const before=prefix?.at(-1).frame;
    const q=before?.pending.find(c=>c.attemptId===old.source.attemptId && c.kind===old.source.kind);
    if (!q || strings(q.payload).filter(v=>v===value).length!==1) continue;
    const diff=change(old.source.payload,q.payload,true);
    if (!diff?.path.length || diff.after!==value || typeof diff.before!=="string") continue;
    const next={inputs:edited(changed,prompt.field,value)};
    const base=pathFor(p,rule,next,stats,gaps);
    if (!base || !prompt.anchors.every(([left,right])=>get(vars(base),left)===get(vars(base),right))) continue;
    const against="request."+diff.path.join(".");
    candidates.set(against,{base,prompt:{...prompt,against}});
  }
  if (candidates.size===1) yield* candidates.values();
}

function* aligned(p,rule,seed,prompt,stats,gaps) {
  if (prompt.kind==="coordinate") {
    if (!seed.alarm) yield* coordinates(p,rule,seed,prompt,stats,gaps);
    return;
  }
  const first=pathFor(p,rule,seed,stats,gaps);
  if (!first) return;
  const value=get(vars(first),prompt.against);
  if (value===undefined) return;
  const inputs=edited(seed.inputs,prompt.field,value);
  const base=pathFor(p,rule,{...seed,inputs},stats,gaps);
  if (base && (!base.alarm || base.route.queued.length===1)) yield {base,prompt};
}

function different(x) {
  if (typeof x==="boolean") return [!x];
  if (typeof x==="string") return [x+"x","x",""].filter(v=>v!==x);
  if (Number.isSafeInteger(x)) return [x+1,x-1,0].filter(v=>v!==x && Number.isSafeInteger(v));
  return [];
}

function contrasts(p,rule,{base,prompt},stats,gaps) {
  const changes=[];
  for (const field of prompt.parts) {
    for (const x of different(get(vars(base),field))) {
      const inputs=edited(base.inputs,field,x);
      const test=pathFor(p,rule,{inputs,alarm:base.alarm},stats,gaps);
      if (!test || base.alarm && test.target.i!==base.target.i) continue;
      changes.push({field,test});
      break;
    }
  }
  if (!changes.some(c=>!same(base.route,c.test.route))) return;
  if (prompt.kind!=="scalar" && !changes.some(c=>same(base.route,c.test.route) &&
      (prompt.kind==="record" || c.field===prompt.field))) return;
  return changes;
}

function auditPrompt(rule,{prompt,base}) {
  const {field,against,parts,anchors}=prompt, values=vars(base);
  const value=get(values,field);
  check(value!==undefined && same(value,get(values,against)) && includes("input",field),
    "Missing initial agreement in a reply trial");
  if (prompt.kind==="record") {
    function keys(v,k) {
      return v && typeof v==="object" ? Object.keys(v).flatMap(f=>keys(v[f],k+"."+f)) : [k];
    }
    check((includes("request",against) || includes("saved",against)) && parts.length>=2 &&
      same(keys(value,field).sort(),parts.toSorted()),"Incomplete reply record trial");
    return;
  }
  const {used,peers}=comparisons(rule.claim);
  if (prompt.kind==="scalar") return check(field==="input" && peers.get(field)===against &&
    same(parts,["input"]) && typeof value==="string","Missing scalar reply comparison");
  check(prompt.kind==="coordinate" && !used.has(field) && anchors.length &&
    anchors.every(([a,b])=>peers.get(a)===b && typeof get(values,a)==="string" && get(values,a)===get(values,b)) &&
    same(parts,[field,...anchors.map(([k])=>k)]),"Changed comparison with the other reply fields");
  const b=base.example;
  check(rule.examples.some(e=>{
    const arg=change(e.inputs[0].init,b.inputs[0].init,true), body=change(e.source.payload,b.source.payload,true);
    return arg?.path.length===1 && body?.path.length && body.after===value && arg.after===value &&
      typeof body.before==="string" && against==="request."+body.path.join(".") &&
      strings(b.source.payload).filter(x=>x===value).length===1 &&
      same(edited(e.inputs.with(0,b.inputs[0]),field,value),b.inputs);
  }),"No single launch change identified the compared request field");
}

function audit(rule,row) {
  const {prompt,base,changes}=row;
  check(rule && hash(JSON.stringify(rule))===row.rule && row.event===rule.event && row.state===rule.state &&
    !rule.claim.peer && changes.length<=limits.fields &&
    new Set(changes.map(x=>x.field)).size===changes.length,"Different reply comparison");
  checkRun(rule,base);
  auditPrompt(rule,row);
  const kept=[], other=[];
  for (const c of changes) {
    check(prompt.parts.includes(c.field) && (!base.after || c.run.example.target.i===base.example.target.i),
      "Unexpected variation in a reply comparison");
    (checkPair(rule,base,c)?kept:other).push(c.field);
  }
  check(other.length && (prompt.kind==="scalar"?other.includes("input"):
    prompt.kind==="coordinate"?kept.includes(prompt.field):prompt.kind==="record" && kept.length) &&
    (!base.after || outcome(base).queued.length===1),"Missing reply variation or contrasting control");
  return {kept,other};
}

export async function replyContrasts(compiler,file,digest,remote) {
  const rules=checkedRemoteRules(remote,digest);
  if (!rules.length) return;
  const rows=[],gaps=new Set(),stats={seeds:0,decisions:0,stores:0};
  const result={digest,rows,stats,limits,
    scope:"Sampled one-field changes to typed replies in fresh SQLite histories. Requests, earlier inputs and clocks are fixed within each group. The same exit can save different data.",
    limitsText:"Simulated services. A changed field can be intentional. Neither authorization nor a requirement to match follows from these examples."};
  try {
    const p=await enforcedProgram(compiler,file);
    if (p.machine.local || p.machine.keyedReplies?.size) return;
    requireThat(p.info.digest===digest,"Changed reply trial build");
    let fresh;
    for (const rule of rules.slice(0,limits.handlers)) {
      try {
        for (const prompt of prompts(p,rule)) {
          let n=0,found=false;
          for (const seed of seeds(rule,rules)) {
            if (++n>limits.seeds || found) break;
            stats.seeds++;
            for (const pair of aligned(p,rule,seed,prompt,stats,gaps)) {
              const proposals=contrasts(p,rule,pair,stats,gaps);
              if (!proposals) continue;
              fresh??=await enforcedProgram(compiler,file,p);
              const base=await replay(fresh,rule,pair.base,stats),changes=[];
              for (const {field,test} of proposals) changes.push({field,run:await replay(fresh,rule,test,stats)});
              const row={event:rule.event,state:rule.state,rule:hash(JSON.stringify(rule)),prompt:pair.prompt,base,changes};
              audit(rule,row);
              rows.push(row);
              found=true;
              break;
            }
          }
        }
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.add(err.message.slice(0,140));
      }
    }
    if (rules.length>limits.handlers) gaps.add("Reply handler limit");
    const report={...result,status:rows.length?"sampled":"unobserved",gaps:[...gaps]};
    return {...report,evidence:stamp(report)};
  } catch (err) {
    return {digest,status:err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified",error:err.message.slice(0,170)};
  }
}

export function checkedReplyContrasts(report,digest,remote) {
  if (!digest || report?.status!=="sampled" || report.digest!==digest || stamp(report)!==report.evidence) return [];
  const rules=checkedRemoteRules(remote,digest);
  try {
    return report.rows.map(row=>{
      const rule=rules.find(r=>r.state===row.state && r.event===row.event);
      return {...row,...audit(rule,row)};
    });
  } catch { return []; }
}
