// A new start and a changed input may still fit the same write record.
// A keyed service may also carry the same reply on two different orders.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { change } from "./receipt-run.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { questions, relation } from "./token-pair-proof.mjs";
import { replayPairSide } from "./token-pair-run.mjs";

const bounds = {steps:prefixLimits.steps,elapsedMs:prefixLimits.elapsedMs,fields:48,sites:16,pairs:6,
  bytes:2<<20,searchMs:3000,callMs:1000,decisions:144,replays:12};
const stamp = report=>hash(JSON.stringify(report));
const scalar = v=>typeof v==="boolean" || typeof v==="string" || Number.isSafeInteger(v);

const value = (obj,field)=>field.split(".").reduce((v,k)=>v?.[wireKey(k)],obj);
function changed(a,b,prefix) {
  const x = change(a,b,true);
  if (x && scalar(x.before) && typeof x.before===typeof x.after && scalar(x.after))
    return [...prefix,...x.path].join(".");
}

// Keep the full schedules for review. The two stores must hand the
// adapter the same operation, attempt, timing and all unedited fields.
function contrast({field,operation,event,key,records,fixedReply},a,b) {
  const x = a.write.payload, y = b.write.payload;
  for (const s of [a,b]) {
    if (!s.inputs[0]?.init || s.anchor<1 || s.anchor!==s.inputs.length-1 ||
        !same(s.answer,s.inputs[s.anchor].event) || s.answer.kind!==event ||
        s.write.kind!==operation || s.write.instanceId!=="sample" || s.write.readonly!==false ||
        s.write.claimGen!==1 || s.write.atMs!==s.inputs[s.anchor].atMs ||
        !scalar(value(s.write.payload,field))) return;
    for (const name of records) {
      const record = s.write.payload[wireKey(name)];
      if (!record || typeof record!=="object" || Array.isArray(record)) return;
    }
  }
  const init = a.inputs[0].init, next = b.inputs[0].init;
  if (key && (!Object.hasOwn(init,key) || !same(init[key],next[key]))) return;
  const start = same(init,next) ? null : changed(init,next,["start"]);
  const input = same(a.answer,b.answer) ? null : changed(a.answer.payload,b.answer.payload,[event]);
  if (start===undefined || input===undefined || !start && !input || same(value(x,field),value(y,field)) ||
      typeof value(x,field)!==typeof value(y,field)) return;
  if (fixedReply && (input || !key || !a.request || !b.request || !scalar(value(x,fixedReply)) ||
      !same(value(x,fixedReply),value(y,fixedReply)))) return;
  const copy = structuredClone(a.inputs);
  copy[0].init = next;
  copy.at(-1).event.payload = b.answer.payload;
  if (!same(copy,b.inputs) || !same({...a.write,payload:y},b.write)) return;
  return {start,input,otherRequests:!same(a.others,b.others) || !same(a.request,b.request),
    onlyField:changed(x,y,[])===field.split(".").map(wireKey).join("."),
    sameRecords:records.every(name=>same(x[wireKey(name)],y[wireKey(name)]))};
}

// A suffix search can already have reached this immediate send. A
// proposed proof must agree with every observed pair, regardless of
// which occurrence, starting field or input the other search varied.
function corroborate(rows,{event,receivedIn,operation,field,records,heldFields},a,b) {
  const seen = [];
  function observe(run) {
    if (!run || run.anchor!==run.inputs.length-1) return;
    const body = run.write.payload, held = (heldFields??records).map(k=>value(body,k)), sent = value(body,field);
    if (seen.some(s=>same(s.held,held) && !same(s.sent,sent)))
      throw new RequestMismatch("The same records accompanied different values in SQLite");
    seen.push({held,sent});
  }
  observe(a);
  observe(b);
  for (const row of rows) if (row.event===event && row.receivedIn===receivedIn && row.operation===operation) {
    for (const s of [row.example,...row.recordTraces??[],...row.pairs?.flatMap(p=>[p.before,p.after])??[]]) observe(s);
  }
}

export async function tokenPairs(plan,rows,p,out) {
  if (p.writerTrials) return;
  const explored = {calls:0,decisions:0,replays:0,rejected:0,guarded:0}, gaps = new Set();
  const results = [], deadline = performance.now()+bounds.searchMs;
  function ask(script) {
    const left = Math.floor(deadline-performance.now());
    requireThat(left>0,"Record comparison budget exhausted");
    explored.calls++;
    return solve(script,bounds,Math.min(bounds.callMs,left));
  }
  const report = {status:"analyzed",digest:plan.digest,bounds,explored,rows:results,
    scope:"Two fresh instances. Compare writes queued immediately by the same handler. Vary at most one starting field and at most one caller or reply field. Keep any declared service key, schedule and remaining inputs fixed.",
    limits:"Examples use the SQLite runner and simulated answers. Earlier requests may differ. A proof compares all direct sites of this handler, including different starts, inputs and clocks. No conclusion about authorization, delivery or later writes."};
  if (!plan.digest || plan.digest!==p.info.digest) return {...report,status:"unverified",error:"Different builds"};
  for (const q of questions(plan,rows,p.key,bounds,gaps)) {
    if (results.length>=bounds.pairs) { gaps.add("record pairs"); break; }
    const row = {...q.claim,status:"open"}, index = results.push(row)-1;
    try {
      requireThat(2*plan.smt.length<bounds.bytes,"Record comparison too large");
      const formula = relation(plan,q);
      const proved = formula.query && ask(formula.query)==="unsat" && !plan.gaps.length;
      // Do not count an unsatisfiable query or a single constant example
      // as proof. Exercise distinct values on real calls on both sides.
      const prior = q.row.pairs?.find(({before,after})=>same(before,q.seed) && contrast(row,before,after)?.onlyField);
      let inputs = prior?.after.inputs ?? formula.propose(ask,!proved);
      if (!inputs && !row.fixedReply && !proved) inputs=formula.propose(ask,true,false);
      requireThat(inputs,"No correlated change found");
      const replay = xs=>replayPairSide(p,q,xs,bounds,explored);
      const before = await replay(q.seed.inputs);
      if (!same(before,q.seed)) throw new RequestMismatch("The original exchange did not replay");
      const after = await replay(inputs);
      if (prior && !same(after,prior.after)) throw new RequestMismatch("The second exchange did not replay");
      const pair = after && contrast(row,before,after);
      requireThat(pair,"No matching pair confirmed in SQLite");
      if (proved) {
        const held=formula.support(ask);
        if (row.fixedReply) row.heldFields=held.map(k=>k.slice(5));
        corroborate(rows,row,before,after);
        const {script,expected} = formula.certify(ask,before,after,held);
        const proof = {digest:hash(script),expected};
        if (out) {
          proof.file = "token-pair-"+index+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        row.proof = proof;
      } else requireThat(pair.onlyField,"Another argument also changed");
      Object.assign(row,{status:proved ? "determined" : "varies",pair,before,after});
    } catch (e) {
      row.reason = e.message.slice(0,180);
      if (e instanceof RequestMismatch) return {...report,status:"disagreement",error:row.reason};
    }
  }
  if (!results.length) return;
  report.gaps = [...gaps];
  return {...report,evidence:stamp(report)};
}

export function tokenPairLines({current,currentInduction:i,currentExecutions:r,currentExchanges:x},{brief=false}={}) {
  if (x?.status!=="analyzed" || x.tokenPairs?.status!=="analyzed" || current?.status!=="analyzed" ||
      i?.status!=="proved" || r?.status!=="sampled") return [];
  const {evidence,...report} = x.tokenPairs;
  if (!report.digest || stamp(report)!==evidence ||
      [i.digest,r.program?.digest,x.program?.digest].some(d=>d!==report.digest)) return [];
  const lines = [], details = [], replies = new Map();
  for (const row of report.rows) {
    const {field,operation,event,receivedIn,records,before,after,pair,proof} = row;
    const origin = x.rows?.[row.group];
    if (row.status==="open" || !origin?.direct || origin.later || origin.reason || origin.event!==event ||
        origin.receivedIn!==receivedIn || origin.operation!==operation ||
        !same(origin.example ?? origin.pairs?.[0]?.before,before) || !same(contrast(row,before,after),pair)) continue;
    const show = s=>JSON.stringify(value(s.write.payload,field));
    const values = show(before).length+show(after).length<72 ? field+" "+show(before)+" vs "+show(after) :
      "different "+field+" values";
    if (row.status==="varies" && pair?.onlyField && row.fixedReply && !pair.input) {
      const equal = same(before.request.payload,after.request.payload);
      const id = JSON.stringify([row.group,row.fixedReply,equal]);
      if (!replies.has(id)) replies.set(id,{row,equal,fields:[]});
      replies.get(id).fields.push(field);
    } else if (row.status==="varies" && pair?.onlyField && pair.sameRecords) {
      const held = Object.keys(before.write.payload).filter(k=>k!==wireKey(field)).join(" and ");
      const note=pair.start ? pair.start+(pair.input ? " and "+pair.input+" changed together." :
        " changed. The "+event+" input stayed the same.") :
        "The same start received two different "+(before.request?"simulated replies":"inputs")+" ("+event+").";
      (pair.start?lines:details).push("SQLite · "+operation+" in two fresh runs · same "+held+" · "+values+".",
        note+(pair.otherRequests ? " Other requests also differed." : ""));
    } else if (row.status==="determined" && pair && !pair.sameRecords && proof?.digest &&
        same(proof.expected,["sat","unsat"])) {
      const held=row.heldFields??records;
      if (!held.length || held.includes(field) || row.fixedReply && !row.heldFields) continue;
      const premise=row.fixedReply ? "matching "+held.join(" and ")+" implies matching " :
        "the same "+held.join(" and ")+" requires the same ";
      (row.fixedReply?details:lines).push("When "+event+" in "+receivedIn+" queues "+operation+
        ", "+premise+field+".",
        "SQLite · Two fresh runs with different records · "+values+".");
    }
    if (brief && lines.length) return lines.every(line=>line.length<=126) ? lines : [];
  }
  for (const {row,equal,fields} of replies.values()) {
    const [op,tag] = row.event.split("::");
    lines.push("SQLite · "+row.operation+" in fresh stores · same service key and "+row.fixedReply+
      " · "+fields.join(" and ")+(fields.length>1 ? " each" : "")+" changed alone.",
      (equal ? "Identical " : "Different ")+op+" requests received the same simulated "+tag+" reply.");
    if (brief) return lines.every(line=>line.length<=126) ? lines : [];
  }
  if (brief) return details.length && details.slice(0,2).every(s=>s.length<=126) ? details.slice(0,2) : [];
  return [...lines,...details];
}
