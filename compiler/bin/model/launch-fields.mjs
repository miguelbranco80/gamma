// Which scalar launch values reach each operation? The existing outgoing
// certificate already quantifies over every issuing branch and occurrence.
// A handler equality about an init parameter covers a whole operation only
// if every occurrence in the checked decision plan belongs to init.
import { enforcedProgram } from "./compare-rules.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { leaves } from "./whole-record.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { launchSamples } from "./launch-replay.mjs";

const wire = key => key.split(".").slice(1).map(wireKey).join(".");
const digest = x => hash(JSON.stringify(x));
const lines = sites => [...new Set(sites.map(x=>x.s.line))].sort((a,b)=>a-b);
const initial = r => r.from===null && r.event===null;

function linked(facts) {
  const out = facts?.outgoing;
  return facts?.status==="proved" && facts.digest && facts.proof?.digest &&
    same(facts.proof.expected,["sat","unsat"]) && out?.status==="analyzed" &&
    out.proof?.digest && out.proof.requires===facts.proof.digest && same(out.proof.expected,["unsat"]);
}

// Recover declaration order from the generated wire types. Ambiguous,
// hidden and absent projections never establish a correspondence.
function fields(layout,schema,shape,roles) {
  const byName = Map.groupBy(Object.keys(shape).filter(k=>roles.includes(k.split(".")[0])),wire);
  requireThat(schema?.[0]==="record","Expected record arguments");
  const result = [];
  for (const [name,t] of Object.entries(schema[1])) {
    let nested;
    try { nested = leaves(layout,t); }
    catch (e) {
      // An optional sibling has no unconditional coordinates. Never
      // drop a partially translated record that contains a visible one.
      if ([...byName.keys()].some(k=>k===name || k.startsWith(name+"."))) throw e;
      continue;
    }
    for (const [part,type] of nested) {
      const path = part ? name+"."+part : name;
      const keys = byName.get(path);
      requireThat(keys?.length===1 && shape[keys[0]]===type,"Missing or ambiguous launch comparison for "+path);
      result.push({key:keys[0],type});
    }
  }
  return result;
}

function questions(plan,layout,proof,gaps) {
  const start = plan.handlers.find(initial);
  const args = fields(layout,["record",layout.args],start.shape,["start","init"]);
  const all = plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends.map(s=>({h,r,s}))));
  const rows = [];
  for (const [operation,sites] of Map.groupBy(all,x=>x.s.operation)) {
    const {kind,shape} = sites[0].s;
    if (!["read","write"].includes(kind)) continue;
    const op = layout.operations[operation];
    requireThat(op?.mode===kind && sites.every(x=>x.s.kind===kind && same(x.s.shape,shape)),
      "Different launch request declarations");
    const contexts = proof.contexts.filter(c=>c.operation===operation);
    const parts = Map.groupBy(sites,({h})=>JSON.stringify([h.from,h.event]));
    requireThat(contexts.length===parts.size && contexts.every(c=>{
      const group = parts.get(JSON.stringify([c.from,c.event]));
      return group && same(c.lines,lines(group));
    }),"Different issuing handlers for "+operation);
    let sent;
    try { sent = fields(layout,op.payload,shape,["sent"]); }
    catch (e) { gaps.add(operation+" · "+e.message); continue; }
    const stable = [], handlers = [];
    const onlyInit = contexts.length===1 && initial(contexts[0]);
    for (const row of proof.rows.filter(r=>r.operation===operation)) {
      const global = row.scope==="operation";
      const matching = global ? sites : parts.get(JSON.stringify([row.from,row.event]));
      requireThat(row.kind===kind && (global || row.scope==="handler") &&
        matching && same(row.lines,lines(matching)),"Unmatched outgoing proof for "+operation);
      const specific = [];
      for (const {key:a,type} of sent) {
        const options = args.filter(({key:b,type:t})=>t===type &&
          (b.startsWith("start.") || !global && initial(row)) &&
          row.facts.some(f=>same(f,{a,op:"==",b})));
        if (options.length!==1 || !matching.every(({s})=>typeof s.fields[a]==="string")) continue;
        const b = options[0].key;
        if (global || onlyInit && b.startsWith("init.")) stable.push({a,b,type});
        else specific.push({a,b,type});
      }
      if (specific.length) handlers.push({from:row.from,event:row.event,fields:specific});
    }
    if (!stable.length && !handlers.length) continue;
    const types = new Set([...stable,...handlers.flatMap(h=>h.fields)].map(f=>f.type));
    const inputs = args.filter(a=>types.has(a.type));
    // Concentrate the extra replay on places where two arguments could
    // be exchanged without a type error. Names never choose an equation.
    if (!inputs.some(a=>inputs.some(b=>a!==b && a.type===b.type))) continue;
    const order = f=>sent.findIndex(s=>s.key===f.a);
    stable.sort((a,b)=>order(a)-order(b));
    rows.push({operation,kind,lines:lines(sites),inputs,stable,handlers});
  }
  return rows;
}

export async function launchFields(compiler,file,facts) {
  if (!linked(facts) || !facts.outgoing.rows.some(r=>r.facts.some(f=>/^(start|init)\./.test(f.b)))) return;
  const gaps = new Set(), result = {
    digest:facts.digest,induction:facts.proof.digest,outgoing:facts.outgoing.proof.digest,
    scope:"Direct scalar equalities on every successful issue of the operation from a fresh start. Handler equalities apply only in that handler.",
    limits:"Selected launch arguments and ordinary records. Names impose no requirement. SQLite examples keep executable guards and simulated adapters. No delivery or recipient guarantee.",
    traces:[],
  };
  try {
    const plan = inductionPlan(compiler,file,facts.digest);
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===facts.digest,"Build changed before checking launch arguments");
    if (p.machine.local || !Object.keys(p.layout.args).length) return;
    result.rows = questions(plan,p.layout,facts.outgoing,gaps);
    if (!result.rows.length) return;
    await launchSamples(compiler,file,plan,p,result,gaps);
    result.status = "analyzed";
    result.source = digest([facts.proof,facts.outgoing]);
    result.observations = digest([result.program,result.rows,result.traces]);
  } catch (e) {
    result.status = e instanceof RequestMismatch ? "disagreement" : "unverified";
    result.error = e.message.slice(0,220);
  }
  result.gaps = [...gaps];
  return result;
}

export function checkedLaunchFields({launchFields:x,currentInduction:facts,currentExecutions:r}) {
  if (x?.status!=="analyzed" || !linked(facts) || r?.status!=="sampled" ||
      facts.digest!==x.digest || r.program?.digest!==x.digest || x.program?.digest!==x.digest ||
      x.program?.ignoredEnforcements!==0 || r.program.ignoredEnforcements!==x.program.enforcements ||
      x.induction!==facts.proof.digest || x.outgoing!==facts.outgoing.proof.digest ||
      x.source!==digest([facts.proof,facts.outgoing]) ||
      x.observations!==digest([x.program,x.rows,x.traces])) return [];
  return x.rows;
}

export function launchLines(e,short=false,combine=false) {
  const changes = [], maps = [], groups = [];
  for (const row of checkedLaunchFields(e)) {
    const {operation,stable,witness,change} = row;
    if (change) {
      const {event,before,after,fields} = change;
      const when = event ? " after "+event : "";
      changes.push(operation+" · SQLite #"+before+" → #"+after+when+" · "+fields.map(k=>k.slice(5)).join(", ")+" changed.");
    }
    if (!witness || !stable.length || short && stable.length<2) continue;
    const terms = stable.map(({a,b})=>a.slice(5)+" ← "+b);
    maps.push("Fresh runs · "+operation+" · "+terms.join(", ")+".");
    if (combine && stable.every(f=>f.b.startsWith("start."))) {
      const pairs=stable.map(({a,b})=>a.slice(5)+" ← "+b.slice(6));
      groups.push(operation+" ("+pairs.join(", ")+")");
    }
  }
  if (short && !changes.length && groups.length>=2 && groups.length===maps.length) {
    const joined="Fresh runs · From start · "+groups.join(". ")+".";
    if (joined.length<=126) return [joined];
  }
  const lines = [...changes,...maps];
  return short ? lines.filter(line=>line.length<=126).slice(0,2) : lines;
}
