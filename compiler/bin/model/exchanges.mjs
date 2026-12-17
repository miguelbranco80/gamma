// Compare fresh instances of one compiled build. A counterexample is
// information for review. Whether the relationship matters belongs to
// the owner, never to a heuristic about operation or argument names.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { afterInput } from "./after-input.mjs";
import { earlierWrites } from "./earlier-writes.mjs";
import { continueExchanges, varyStarts } from "./exchange-continuations.mjs";
import { fixedFields } from "./exchange-fixed.mjs";
import { exchangeGroups, proveExchanges } from "./exchange-proof.mjs";
import { insertions } from "./exchange-insertions.mjs";
import { compareExchange, contradictsExchange, exchangeValue as value, replayExchange } from "./exchange-replay.mjs";
import { withDecisionScopes } from "./exchange-scopes.mjs";
import { routeSamples, routeSearch } from "./exchange-routes.mjs";
import { proveTerms } from "./exchange-terms.mjs";
import { tokenPairs } from "./token-pairs.mjs";
import { hasTokenWrites, tokenWrites } from "./token-writes.mjs";
import { requestComparisons } from "./request-comparisons.mjs";
import { requestConditions } from "./request-conditions.mjs";
import { variationSearch } from "./exchange-variations.mjs";
import { writerExchanges } from "./writer-exchanges.mjs";
import { recordObservations } from "./record-flow.mjs";
import { checkedRemoteRules } from "./remote-rules.mjs";
import { suggestions } from "./exchange-search.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { prefixLimits } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, handlers: 192, sites: 384, groups: 24, fields: 24, prefixes: 4, assignments: 32,
  writerBatchSteps: 13, writerBatchInputs: 16, writerBatchAnswers: 2,
  writerInputs: 4, writerReplies: 8, attempts: 5, recordAttempts: 2, decisions: 384, replays: 48, pairs: 4 };
const wire = k => k.split(".").slice(1).map(wireKey);
const missing = (g,k) => g.targets.some(t => t.s.fields[k] === undefined);

function omitted(layout, g) {
  const covered = new Set(g.fields.map(k => wire(k).join("."))), other = new Map();
  const projected = new Set(Object.keys(g.shape).map(k => wire(k).join(".")));
  let visits = 0;
  function visit(shape, path, depth) {
    const name = path.join(".");
    if (++visits > 256) { other.set("…","Field inventory budget"); return; }
    if (covered.has(name)) return;
    if (depth < 16 && typeof shape === "string" && Object.hasOwn(layout.types,shape))
      return visit(layout.types[shape],path,depth+1);
    if (depth < 16 && shape?.[0] === "refined") return visit(shape[1],path,depth+1);
    if (depth < 16 && shape?.[0] === "record")
      return Object.entries(shape[1]).forEach(([k,v]) => visit(v,[...path,k],depth+1));
    other.set(name, projected.has(name) ? "Field budget" : depth >= 16 ? "Record depth" :
      Array.isArray(shape) ? "No scalar projection for " + shape[0] : "Absent from the scalar plan");
  }
  visit(layout.operations[g.row.operation].payload, [], 0);
  if (other.size) g.row.omissionReasons = Object.fromEntries(other);
  return [...other.keys()];
}

// A discovered sample can cross opaque guards which are deliberately
// absent from the scalar formulas. Reuse only the proposed inputs. Select
// the actual answer and both requests afresh in each guarded store.
function* proposals(plan, g, stats, gaps, samples) {
  for (const pair of samples) if (pair.operation === g.row.operation && pair.events.some(s => s.event.kind === g.row.event)) {
    const sides = [pair.before,pair.after].map(s => ({ attempt: pair.writeAttemptId,
      inputs: [{ init:s.init, atMs:0 }, ...pair.events] }));
    yield { sides, from:"authorityPairs" };
  }
  yield* suggestions(plan,g,bounds,stats,gaps);
}

// A later reply suggests a write attempt and the inputs before it.
// Stop at a possible issuing decision, even if other inputs intervened.
// The exchange runner independently checks the anchor, actual issue,
// saved row and adapter handoff in a new guarded store.
function replyPrefixes(g, histories) {
  const questions = [], seen = new Set();
  for (const inputs of histories) {
    const {kind,attemptId} = inputs.at(-1).event;
    if (kind.split("::")[0] !== g.row.operation) continue;
    const first = inputs.findIndex(s => s.event?.kind === g.row.event);
    if (first < 1) continue;
    for (let i = Math.min(inputs.length-2,bounds.steps-1); i >= first; i--) {
      if (!g.targets.some(t => t.h.event === inputs[i].event?.kind)) continue;
      const side = { attempt:attemptId, inputs:inputs.slice(0,i+1) };
      const key = JSON.stringify(side);
      if (seen.has(key)) continue;
      seen.add(key);
      questions.push({ sides:[structuredClone(side)] });
      if (questions.length === bounds.prefixes) return questions;
    }
  }
  return questions;
}

async function observe(p,g,stats,gaps,questions,variations) {
  const { row, proved } = g;
  const compareRecord = recordObservations(g);
  const varied = new Map(), disagreement = new Set();

  const contradicts = (k,a,b) => contradictsExchange(p,proved.get(k),a,b);
  function add(a,b,q) {
    compareRecord?.(b);
    const match = b && compareExchange(a,b);
    if (match) {
      const changed = g.fields.filter(k => !same(value(a,k),value(b,k)));
      for (const k of changed) if (contradicts(k,a,b)) disagreement.add(k);
      if (changed.some(k => !varied.has(k) || disagreement.has(k))) {
        row.pairs ??= [];
        for (const k of changed) varied.set(k,row.pairs.length);
        row.pairs.push({ ...match, changed: changed.map(k => k.slice(5)), before:a, after:b,
          ...(q.from ? { from:q.from } : { queryDigest:q.digest }) });
      }
    }
  }
  let start = stats.assignments;
  const replay = side => p.writerTrials ? side : replayExchange(p,g,side,bounds,stats,gaps);
  for (const q of questions) {
    const a = await replay(q.sides[0]);
    if (q.record && !p.writerTrials) start++;
    if (a) {
      compareRecord?.(a);
      if (q.from === "insertedInput") row.insertedInput = true;
      row.example ??= a;
      if (q.record) continue;
      if (q.sides.length === 1) break;
      const b = await replay(q.sides[1]);
      add(a,b,q);
      if (disagreement.size || row.pairs?.length >= bounds.pairs || (row.insertedInput && row.pairs) ||
          g.fields.every(k => ["exchange","sameKey"].includes(proved.get(k)) || varied.has(k))) break;
    }
    if (stats.assignments - start >= bounds.attempts) { gaps.add("attempts"); break; }
    if (!p.writerTrials && (stats.decisions >= bounds.decisions || stats.replays >= bounds.replays)) break;
  }
  const open = k => !varied.has(k) && (!proved.has(k) || proved.get(k)==="sameStart");
  const stop = () => disagreement.size || row.pairs?.length >= bounds.pairs;
  if (variations && row.example && !stop() && g.fields.some(k => open(k) || proved.has(k))) {
    // A proof cannot suppress a replay that would contradict it.
    const useful = (a,b) => g.fields.some(k => !same(value(a,k),value(b,k)) && (open(k) || contradicts(k,a,b)));
    await variations.run(g,row.example,useful,(a,b,q) => {
      compareRecord?.(a);
      add(a,b,q);
      return stop() || !g.fields.some(open);
    });
  }
  if (!row.example) row.reason = "No matching write confirmed in SQLite";
  else delete row.reason;
  row.fields = [];
  for (const k of g.fields) {
    const field = { name: k.slice(5) };
    if (row.example && proved.has(k) && value(row.example,k) !== undefined) field.determinedBy = proved.get(k);
    if (field.determinedBy && g.terms?.has(k)) field.derivation = g.terms.get(k);
    if (varied.has(k)) Object.assign(field, { status: disagreement.has(k) ? "disagreement" : "varies", pair: varied.get(k) });
    else if (field.determinedBy) field.status = field.determinedBy === "exchange" ? "determined" : "conditional";
    else Object.assign(field, { status:"open", reason: row.reason ??
      (missing(g,k) ? "Unmodeled expression on a write path" : "Inconclusive source check and search") });
    row.fields.push(field);
  }
  if (row.pairs) delete row.example;
}

export async function exchanges(compiler, file, digest, out, { peerFile, samples = [], remoteRules } = {}) {
  const gaps = new Set(), stats = { paths:0, routes:0, routeMoves:0, queries:0, assignments:0,
    decisions:0, rejected:0, guarded:0, replays:0 };
  const result = { status:"unverified", bounds, explored: stats,
    scope: "Two fresh runs of this build. Same request body and handled reply in the named state, or same handled caller payload. Compare requests newly queued by that decision or later decisions, including retries. Earlier pending writes may reach the adapter afterward. A same-decision row restricts writes to that exact decision. sameKey and sameStart additionally hold the service key or the entire start fixed.",
    limits: "Only when both writes occur. Other inputs, context, schedules, and attempts may differ. Replies are hypothetical. No claim about permission, causality, delivery, other stores or upgrades." };
  try {
    const plan = inductionPlan(compiler,file,digest,{exchange:true});
    const prior = await program(compiler,file);
    requireThat(prior.info.digest === plan.digest, "Build changed during exchange analysis");
    const groups = withDecisionScopes(exchangeGroups(plan,prior,bounds,gaps),bounds,gaps);
    if (!groups.length) {
      // An initial write can have no preceding caller or selected reply.
      if (!hasTokenWrites(plan) || prior.machine.local?.role==="writer") return;
      const p=await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,prior),peerFile);
      const writes=await tokenWrites(compiler,plan,undefined,p,out);
      if (!writes) return;
      return {status:writes.status,program:p.info,rows:[],tokenWrites:writes,
        scope:writes.scope,limits:writes.limits,gaps:writes.gaps??[],error:writes.error};
    }
    const cert = proveExchanges(plan,groups,bounds);
    if (cert) {
      if (out) writeFileSync(join(out,"exchanges.smt2"), cert.script);
      result.proof = cert.proof;
    }
    proveTerms(plan,groups);
    result.rows = groups.map(g => g.row);
    const p = prior.machine.local?.role === "writer" ?
      await writerExchanges(compiler,file,prior,peerFile,groups,bounds,stats,gaps) :
      await beforeHandoff(compiler,file,await enforcedProgram(compiler,file,prior),peerFile);
    result.program = p.info;
    if (p.writerTrials) result.limits += " Writer samples use one or two live callers. A local answer in a two-item " +
      "batch assumes a verifier accepting an exact external reply for a request carrying the queued subject. " +
      "The store checks and resumes the first caller. The actual host may require more evidence.";
    const variations = !p.writerTrials && variationSearch(p,bounds);
    const unresolved = [];
    for (const g of groups) {
      g.row.omitted = omitted(prior.layout,g);
      if (g.row.reason) {
        recordObservations(g);
        g.row.fields = g.fields.map(k => ({ name: k.slice(5), status:"open", reason:g.row.reason }));
        continue;
      }
      const questions = p.writerTrials ? p.writerTrials.get(g) : proposals(plan,g,stats,gaps,samples);
      await observe(p,g,stats,gaps,questions,variations);
      if (!p.writerTrials && !g.row.example && !g.row.pairs) unresolved.push(g);
    }
    const reach = afterInput(plan,prior.machine,groups,bounds);
    if (reach) {
      if (reach.graph) {
        const trials = routeSearch(plan,reach.graph,unresolved.filter(g=>g.row.later),bounds,gaps,stats,[...samples,...routeSamples(groups)]);
        for (const {g,questions} of trials) await observe(p,g,stats,gaps,questions,variations);
      }
      result.afterInput = reach.summary;
      if (out && reach.script) writeFileSync(join(out,"after-input.smt2"),reach.script);
    }
    // A bounded retry cannot displace existing pairs or exclusions.
    const missing = unresolved.filter(({row}) => !row.example && !row.pairs && !row.reachability);
    if (missing.length && remoteRules && !p.machine.local) {
      const histories = checkedRemoteRules(remoteRules,plan.digest).filter(r => r.mode === "write" && !r.claim.peer)
        .flatMap(r => r.examples.map(e => e.inputs));
      for (const g of missing) {
        const questions = replyPrefixes(g,histories);
        if (!questions.length) continue;
        const retry = stats.replyPrefixes ??= { assignments:0, decisions:0, rejected:0, guarded:0, replays:0 };
        await observe(p,g,retry,gaps,questions,variations);
      }
      if (stats.replyPrefixes) result.limits += " A separate retry of remote reply inputs uses the same execution limits.";
    }
    // Retry only open suffix questions after the original searches.
    if (!p.machine.local) {
      for (const g of missing) {
        if (!g.row.later || g.row.example || g.row.pairs) continue;
        const questions = insertions(g,groups,bounds);
        if (!questions.length) continue;
        const retry = stats.insertions ??= { assignments:0, decisions:0, rejected:0, guarded:0, replays:0 };
        await observe(p,g,retry,gaps,questions,variations);
      }
      if (stats.insertions) result.limits += " Inserting one input into a confirmed path uses a separate allowance with the same execution limits.";
      const fixed = fixedFields(plan,groups,result.proof,bounds,gaps);
      if (fixed) {
        result.fixedFields = fixed.report;
        if (out) writeFileSync(join(out,fixed.report.proof.file),fixed.script);
      }
      const extra = await continueExchanges(plan,p,groups,bounds,gaps);
      const starts = await varyStarts(p,groups,bounds,gaps,extra);
      if (extra) stats.continuations = extra;
      if (starts) stats.startVariations = starts;
      if (extra || starts) {
        result.bounds = {...bounds,initialPairs:bounds.pairs,pairs:bounds.pairs+1};
        result.limits += " Later inputs and changed starts share a separate search allowance with the same decision, assignment and replay limits. Each can add one comparison per row within the total pair limit.";
      }
    }
    if (variations) result.variations = variations.summary();
    result.earlierWrites = await earlierWrites(plan,prior.machine,p,groups,reach?.retireOnly);
    const disagrees = f => f.status === "disagreement";
    result.status = result.afterInput?.status === "disagreement" || result.rows.some(r => r.fields.some(disagrees) || r.recordChecks?.some(disagrees)) ? "disagreement" :
      result.rows.some(r => r.example || r.pairs) ? "analyzed" : "no-replay";
    if (result.status==="analyzed") {
      result.requestConditions = requestConditions(plan,result.rows);
      result.requestComparisons = await requestComparisons(plan,result.rows,p,out);
      if (result.requestComparisons?.status==="disagreement") result.status = "disagreement";
      else {
        result.tokenPairs = await tokenPairs(plan,result.rows,p,out);
        if (result.tokenPairs?.status==="disagreement") result.status = "disagreement";
        else {
          result.tokenWrites = await tokenWrites(compiler,plan,result,p,out);
          if (result.tokenWrites?.status==="disagreement") result.status = "disagreement";
        }
      }
    }
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result, gaps: [...gaps] };
}
