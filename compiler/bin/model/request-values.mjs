// Rank one observed difference, never a rule about what the two services
// should receive. Each side of an exchange pair is its own SQLite replay.
import { same, wireKey } from "./load.mjs";
import { conditionLine } from "./request-conditions.mjs";

const path = key => key.split(".").slice(1).map(wireKey).join(".");
const read = (obj, key) => key.split(".").reduce((v,k) => v?.[k], obj);

// Require plain operation-wide start equalities, also true in the replay.
function copies(rows, call, init) {
  const row = rows.find(r => r.operation === call.kind && r.scope === "operation");
  const result = [];
  for (const f of row?.facts ?? []) {
    if (f.op !== "==" || Object.keys(f).length !== 3 || typeof f.b !== "string" || !f.a.startsWith("sent.") ||
        !f.b.startsWith("start.") || f.a.includes("#") || f.b.includes("#")) continue;
    const field = path(f.a), value = read(init, path(f.b));
    if (value === read(call.payload, field)) result.push({ field, from: f.b, value });
  }
  return result;
}

function difference(row, run, proof, sources, conditions) {
  const { request, write, answer, inputs, anchor } = run;
  const init = inputs?.[0]?.init;
  if (!init || !request || !write || !answer || request.kind !== row.request || write.kind !== row.operation ||
      !request.instanceId || request.instanceId !== write.instanceId || !(request.attemptId < write.attemptId) ||
      answer.kind !== row.event || !same(answer, inputs[anchor]?.event) ||
      request.claimGen !== 1 || write.claimGen !== 1 || !(request.atMs <= write.atMs) ||
      request.attemptId !== answer.attemptId || request.claimGen !== answer.claimGen) return;
  const a = copies(proof, request, init), b = copies(proof, write, init);
  const shared = a.find(x => typeof x.value === "string" && x.value.length && b.some(y => x.from === y.from));
  if (!shared) return;
  for (const [fixed, other] of [[request,b],[write,a]]) {
    for (const { field, from, value } of other) {
      const n = read(fixed.payload, field);
      if (!Number.isSafeInteger(n) || !Number.isSafeInteger(value) || n === value) continue;
      if (!sources.some(s => s.name === fixed.kind+"."+field && s.stable && same(s.term,["int",n]))) continue;
      const show = c => c.kind+"."+field+" = "+(c === fixed ? n : value+" ("+from+")");
      const replay = "SQLite replay · same "+shared.from+" · "+show(request)+", then "+show(write)+".";
      const condition = conditionLine(conditions,sources,request,write,fixed,field,from,n);
      return condition ? [replay,condition] : [replay];
    }
  }
}

export function requestValueLines({current, currentInduction:p, currentExecutions:r, currentExchanges:x},
  { includeCondition=false }={}) {
  const sources = current?.requestSources, out = p?.outgoing;
  if (current?.status !== "analyzed" || sources?.truncated !== false || p?.status !== "proved" ||
      !p.proof?.digest || out?.status !== "analyzed" || !out.proof?.digest || out.proof.requires !== p.proof.digest ||
      r?.status !== "sampled" || x?.status !== "analyzed" || !p.digest ||
      p.digest !== x.program?.digest || p.digest !== r.program?.digest) return [];
  const conditions = includeCondition && x.requestConditions?.digest===p.digest ? x.requestConditions : undefined;
  for (const row of x.rows) {
    if (row.source !== "reply" || !row.request || row.request === row.operation ||
        !row.event?.startsWith(row.request+"::")) continue;
    const h = current.automatic?.history?.find(h => h.kind === "request" && h.name === row.operation);
    if (!h?.alwaysQueuedEarlier?.includes(row.request) || !h.alwaysHandled?.includes(row.event)) continue;
    for (const run of [row.example,...(row.pairs ?? []).flatMap(pair => [pair.before,pair.after])]) {
      const lines = run && difference(row, run, out.rows, sources.fields, conditions);
      if (lines) return lines;
    }
  }
  return [];
}
