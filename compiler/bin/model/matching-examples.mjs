// Two equal requests or public views can be deliberate. Suggest questions
// only after the complete histories commit under the executable rules.
import { sameValue } from "../../../runtime/src/index.ts";
import { methodOf, requireThat, wireKey } from "./load.mjs";
import { enforcedProgram, supported } from "./compare-rules.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { decision, commitStep } from "./guided-replay.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const limits = { groups:64, simultaneous:16, answers:256, candidates:4, steps:16, runs:24 };
const word = row => row.variant ? row.tag+"."+row.variant : row.tag;
function answer(views,path) {
  const [version,...fields] = path.split(".");
  return fields.reduce((v,k)=>v?.[wireKey(k)],views[version]);
}

// Use direct text labels on explicitly separate view arms. Ignore presence
// bits and grouped answers, including A | B split over several lines.
function labels({ projection,automatic }) {
  const fields = [];
  for (const [path, byState] of Object.entries(projection.views)) {
    const [version] = path.split(".");
    if (path.split(".").length > 2) continue;
    const rows = [];
    for (const tag of automatic.declaredTerminals) {
      const line = projection.separateArms?.[version]?.[tag], label = byState[tag];
      if (!line) continue;
      if (typeof label === "string") rows.push({tag,label,line});
      else if (label && typeof label === "object") {
        for (const [variant,text] of Object.entries(label)) {
          if (typeof text === "string") rows.push({tag,variant,label:text,line});
        }
      }
    }
    const distinct = new Set(rows.map(r=>r.label)).size;
    if (distinct > 1 && distinct < rows.length) fields.push({ path, rows });
  }
  return fields;
}

export function matchingExamples(model) {
  const fields = labels(model);
  const lanes = model.automatic.operations.some(o=>methodOf(o.operation) !== o.operation);
  if (!lanes && !fields.length) return;
  const requests = new Map(), issued = new Map(), answers = new Map(), gaps = new Set();
  let count = 0;
  function group(table,key,create) {
    if (table.has(key)) return table.get(key);
    if (table.size >= limits.groups) { gaps.add("groups"); return; }
    table.set(key,create());
    return table.get(key);
  }
  function observe(step,trace) {
    if (trace.length > limits.steps) { gaps.add("steps"); return; }
    const last = step.snapshots.at(-1);
    // Suppress conventional first-reply-wins reads. At least one path
    // must actually handle two ordinary replies for these exact attempts.
    if (issued.size && step.received && !/::(TimedOut|Expired|UncertainCrash)$/.test(step.received.reply)) {
      const id = trace.at(-1).event.attemptId;
      for (const seed of issued.get(id) ?? []) {
        if (seed.trace || !sameValue(seed.prefix,trace.slice(0,seed.prefix.length))) continue;
        const replies = seed.pair.map(c=>trace.slice(seed.prefix.length).find(t=>
          t.event.attemptId===c.attemptId && !/::(TimedOut|Expired|UncertainCrash)$/.test(t.event.kind)));
        if (replies.every(Boolean)) seed.trace = trace;
      }
    }
    // Only consider distinct routes issued together and still pending.
    // A sample with unequal arguments on this pair suppresses the question.
    if (lanes) for (const s of step.snapshots) {
      const sent = s.requests.filter(c=>!c.local && methodOf(c.kind)!==c.kind &&
        Object.keys(c.payload).length && step.frame.pending.some(p=>p.attemptId===c.attemptId));
      if (sent.length > limits.simultaneous) { gaps.add("simultaneous"); continue; }
      for (const [i,a] of sent.entries()) for (const b of sent.slice(i+1)) {
        if (a.kind===b.kind || methodOf(a.kind)!==methodOf(b.kind)) continue;
        const key = JSON.stringify([s.from,s.event?.kind,...[a.kind,b.kind].sort()]);
        const g = group(requests,key,()=>({seeds:[]}));
        if (!g) continue;
        if (!sameValue(a.payload,b.payload)) g.different = true;
        else if (g.seeds.length < limits.candidates) {
          const seed = { prefix:trace, pair:[a,b] };
          g.seeds.push(seed);
          for (const {attemptId} of seed.pair) {
            if (!issued.has(attemptId)) issued.set(attemptId,[]);
            issued.get(attemptId).push(seed);
          }
        }
      }
    }
    if (!step.observation.done || !last.handled || step.snapshots.length!==1) return;
    const state = step.frame.state, views = step.observation.views;
    for (const f of fields) {
      const selected = f.rows.find(r=>r.tag===state.tag && (!r.variant || r.variant===state.value?.tag));
      if (!selected || answer(views,f.path)!==selected.label) continue;
      const key = JSON.stringify([f.path,last.from,trace[0].init,trace.slice(1).map(t=>[t.atMs,t.event.kind])]);
      const g = group(answers,key,()=>({path:f.path,rows:[]}));
      if (!g) continue;
      if (count >= limits.answers) { gaps.add("answers"); break; }
      if (g.rows.some(r=>r.name===word(selected) && sameValue(r.views,views))) continue;
      count++;
      g.rows.push({ name:word(selected),line:selected.line,label:selected.label,trace,views,state });
    }
  }
  function* proposals() {
    for (const {seeds,different} of requests.values()) if (!different && seeds.length)
      yield { type:"lanes", seeds:seeds.filter(s=>s.trace).map(s=>[s]) };
    // Require a contrasting third answer from this very handler. Comparing
    // one field alone could hide a distinguishing value in another version.
    for (const {path,rows} of answers.values()) {
      const seeds = [];
      for (const [i,a] of rows.entries()) {
        const b = rows.slice(i+1).find(r=>r.name!==a.name && sameValue(a.views,r.views));
        const c = b && rows.find(r=>r.label!==a.label);
        if (c) seeds.push(a.line <= b.line ? [a,b,c] : [b,a,c]);
        if (seeds.length===limits.candidates) break;
      }
      if (seeds.length) yield { type:"views",path,seeds };
    }
  }
  async function replay(compiler,file,digest) {
    const result = { limits, tried:0, questions:[], scope:"Bounded examples with simulated inputs. " +
      "Replay uses fresh SQLite and executable rules. Equal bodies or public views can be intentional." };
    const found = new Set();
    let p;
    for (const {type,path,seeds} of proposals()) {
      if (found.has(type)) continue;
      for (const seed of seeds) {
        if (result.tried + seed.length > limits.runs) { gaps.add("runs"); break; }
        try {
          if (!p) {
            const probe = await enforcedProgram(compiler,file);
            requireThat(probe.info.digest===digest,"Build changed before replay");
            supported([probe]);
            p = await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,probe));
          }
          const samples = [];
          for (const item of structuredClone(seed)) {
            result.tried++;
            samples.push(await confirm(p,item));
          }
          result.questions.push({ type,path,samples });
          found.add(type);
          break;
        } catch (error) { gaps.add(error.message); }
      }
    }
    return { ...result, gaps:[...gaps] };
  }
  return { observe,replay };
}

async function confirm(p, {trace,pair,prefix,views,name,state,line}) {
  return scriptedRun(p,async run=>{
    let frame, claims;
    const inputs = [];
    for (const input of trace) {
      if (pair && prefix.length===inputs.length) {
        const replies = pair.map(c=>trace.slice(prefix.length).find(t=>t.event.attemptId===c.attemptId).event);
        await run.claim(replies);
        claims = readClaims(run,pair);
      }
      requireThat(!input.event || input.event.kind !== p.machine.local?.reply,"Expected a real local peer");
      const next = decision(p,frame,input);
      requireThat(next.frame,"Input rejected on replay");
      const delivered = await commitStep(run,{input,steps:next.steps});
      inputs.push({...delivered,atMs:input.atMs});
      frame = next.frame;
    }
    const stored = run.state();
    requireThat(sameValue(stored,frame.state),"Different state after commit");
    if (pair) {
      requireThat(claims?.length === 2 && claims.every(c=>run.trace.some(t=>
        !t.ignored && !t.deferred && t.input?.event?.attemptId===c.attemptId)),
        "Both active claims must be handled");
      return { inputs, claims, trace:run.trace };
    }
    const actual = Object.fromEntries(Object.entries(p.views).map(([k,read])=>[k,read(stored)]));
    requireThat(p.machine.terminalTags.has(stored.tag) && sameValue(stored,state) && sameValue(actual,views),
      "Different terminal answer after commit");
    return { inputs,name,line,views:actual,state:stored,trace:run.trace,calls:run.calls };
  });
}

// Don't accept an identical proposal if the store or an adapter differs.
export function readClaims(run,pair) {
  const [left,right] = pair;
  requireThat(left.kind!==right.kind && left.attemptId!==right.attemptId &&
    methodOf(left.kind)===methodOf(right.kind) && sameValue(left.payload,right.payload),
    "Expected the same body on different lanes");
  const query = run.store.db.prepare("SELECT * FROM outbox WHERE instance_id=? AND attempt_id=?");
  return pair.map(cmd=>{
    const claim = run.calls.find(c=>c.attemptId===cmd.attemptId);
    requireThat(claim?.kind===cmd.kind && claim.claimGen===1 && run.store.ownsClaim(claim) &&
      sameValue(claim.payload,cmd.payload),"Missing or changed active claim");
    const row = query.get(claim.instanceId,claim.attemptId);
    requireThat(row?.status==="Dispatched" && row.claim_gen===claim.claimGen && row.kind===claim.kind &&
      sameValue(JSON.parse(row.payload_json),claim.payload),"Stored body changed");
    return claim;
  });
}

export function printMatchingExamples(runs,value) {
  for (const {type,path,samples:[a,b,c]} of runs?.matchingExamples?.questions ?? []) {
    if (type==="lanes") {
      const [x,y] = a.claims;
      console.log("  In SQLite,",x.kind,"and",y.kind,"were both in flight with",value(x.payload)+".");
      console.log("    The machine handled both simulated replies. Should both lanes send the same input?");
    } else {
      console.log("  With simulated inputs, SQLite committed",a.name,"and",b.name,"with identical public views",value(a.views)+".");
      console.log("    The same handler gave",c.name,"with",path,value(answer(c.views,path))+". Should callers distinguish",a.name,"and",b.name+"?");
    }
  }
}
