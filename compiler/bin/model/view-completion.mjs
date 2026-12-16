// Can one successful read distinguish unfinished work from every
// terminal state? Use all declared arms, including the unreachable ones.
// Only literal answers from the checked view can separate a pair.
import { checkFresh, describeFresh } from "./view-completion-fresh.mjs";
import { same, wireKey } from "./load.mjs";

const limits = { rows:1024, comparisons:500000 };
const literal = v => typeof v==="boolean" || typeof v==="string";
const keys = o => Object.keys(o ?? {}).sort();

function cases(p,tag) {
  const state = p.layout.states[p.machine.version][tag];
  const type = typeof state==="string" && p.layout.types[state];
  if (type?.[0]==="variants") return keys(type[1]);
}

function byVersion(p, projection, version, live, done) {
  const fields = Object.keys(projection).filter(k=>k.split(".")[0]===version);
  const rows = [];
  const open = reason => ({ version,status:"open",reason });
  for (const tag of [...live,...done]) {
    const data = fields.map(k=>projection[k][tag]);
    // Demand the exact variant set from the executable protocol as well.
    const conditional = data.filter(v=>v && typeof v==="object");
    const variants = conditional.length && done.includes(tag) ? cases(p,tag) : undefined;
    if (conditional.length && (!variants?.length || conditional.some(v=>!same(keys(v),variants))))
      return open("Incomplete constructor table for "+tag);
    for (const variant of variants ?? [undefined]) {
      if (rows.length>=limits.rows) return open("Too many view cases");
      const facts = {};
      for (const [i,f] of fields.entries()) {
        const value = literal(data[i]) ? data[i] : data[i]?.[variant];
        if (literal(value)) facts[f]=value;
      }
      rows.push({tag,variant,done:done.includes(tag),facts});
    }
  }

  const pending = rows.filter(r=>!r.done), final = rows.filter(r=>r.done);
  const pairs = pending.length*final.length;
  if (pairs*Math.max(1,fields.length)>limits.comparisons) return open("Too many comparisons");
  // Prefer a single yes/no answer, then any one complete path. If the
  // discriminator varies by pair, keep the joint patterns instead.
  const pathOrder = fields.toSorted((a,b)=>rank(a)-rank(b));
  function rank(k) {
    return rows.every(r=>typeof r.facts[k]==="boolean") ? 0 : k.endsWith(".tag") ? 2 : 1;
  }
  const always = new Set(pathOrder), chosen = new Set();
  for (const a of pending) for (const b of final) {
    let first;
    for (const k of pathOrder) {
      if (Object.hasOwn(a.facts,k) && Object.hasOwn(b.facts,k) && a.facts[k]!==b.facts[k])
        first ??= k;
      else always.delete(k);
    }
    if (!first) return {...open("No distinguishing literal for this pair"),pending:a,terminal:b};
    chosen.add(first);
  }
  const paths = always.size ? [[...always][0]] : pathOrder.filter(k=>chosen.has(k));
  const patterns = rows.map(({tag,variant,done,facts})=>({
    tag, ...(variant && {variant}), done,
    match:Object.fromEntries(paths.filter(k=>Object.hasOwn(facts,k)).map(k=>[k,facts[k]])),
  }));
  return {version,status:"separated",paths,pairs,patterns};
}

export function viewCompletion(p, {projection,automatic}) {
  const versions = keys(p.views);
  if (!versions.length) return;
  const tags = keys(p.layout.states[p.machine.version]);
  const done = [...p.machine.terminalTags].sort();
  const live = tags.filter(tag=>!p.machine.terminalTags.has(tag));
  if (!live.length || !done.length || !same(live,keys(p.machine.source.states)) ||
      !done.every(t=>tags.includes(t)) || !same(done,[...automatic.declaredTerminals].sort())) return;
  return {
    limits, scope:"Successful reads of the checked view, by version. All declared states, even unreachable ones. "+
      "Missing fields in a pattern are unconstrained. Assumes a well-typed state. No claim about eventual completion or read availability.",
    versions:versions.map(v=>byVersion(p,projection.views,v,live,done)),
  };
}

// Cross-check each retained pattern against the real generated answers,
// independently of which vertices and events the graph made reachable.
export function checkCompletion(completion,step) {
  if (!completion) return;
  const {tag,value} = step.frame.state, {views,done} = step.observation;
  for (const r of completion.versions) {
    if (r.status!=="separated") {
      const miss = checkFresh(r,views,done);
      if (miss) return miss;
      continue;
    }
    const matches = r.patterns.filter(p=>Object.entries(p.match).every(([k,expected])=>{
      const [version,...keys] = k.split(".");
      return keys.reduce((v,key)=>v?.[wireKey(key)],views[version])===expected;
    }));
    if (matches.some(m=>m.done!==done) || !matches.some(m=>m.tag===tag && (!m.variant || m.variant===value?.tag)))
      return {check:"view completion",version:r.version,tag,done,actual:views[r.version]};
  }
}

export function printCompletion(runs,value,log=console.log) {
  if (runs?.status!=="sampled") return;
  for (const v of runs.viewCompletion?.versions ?? []) {
    if (v.status!=="separated") {
      const line = describeFresh(v,value);
      if (line) log(line);
      continue;
    }
    if (v.paths.length===1) {
      const [k] = v.paths;
      const labels = [...new Set(v.patterns.filter(p=>!p.done).map(p=>p.match[k]))];
      log("  A successful read of",k,"tells you whether this has finished."+
        (labels.length<=4 && labels.every(v=>JSON.stringify(v).length<=65) ? " Unfinished when the answer is "+labels.map(value).join(" or ")+"." : ""));
    } else log("  Read",v.paths.join(" and "),"together to tell whether this has finished. See the patterns in --json.");
  }
}
