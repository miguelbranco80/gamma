// Keep the new property separate from a concrete change or a sampled path.
// In particular, losing a proof need not mean that the property is false.
import { rankingChanges } from "./ranking-text.mjs";
import { outgoingMessages, outgoingChanges } from "./outgoing-text.mjs";
import { requestLimitMessages, requestLimitChanges } from "./request-limit-text.mjs";
import { tagSlot } from "./induction-logic.mjs";
import { redundantBoolean } from "./prerequisites.mjs";

const stateField = k => k === "saved" || k.startsWith("saved.");
const label = k => typeof k === "string" ? k.replace(/^saved\.(?!#)/, "").replace(/^queued\((.+)\)$/, "the number of $1 requests queued") : k;
const list = tags => tags.length < 2 ? tags.join("") : tags.slice(0, -1).join(", ") + " and " + tags.at(-1);

function tagTest(a,b) {
  const end = a.lastIndexOf(".#is"), name = a.slice(end+4);
  if (name.startsWith("_")) return a.slice(0,end) + (b ? " is " : " excludes ") + name.slice(1);
  const tag = name === "Some" ? b ? "Some" : "None" : b ? "Ok" : "Err";
  return a.slice(0,end) + " is " + tag;
}

function describe(f) {
  if (tagSlot(f.a)) return tagTest(label(f.a),f.b);
  const op = { "==": "equals", "!=": "differs from", "<=": "is at most", ">=": "is at least",
    "<": "is less than", ">": "is greater than" }[f.op];
  if (f.op === "==" && String(f.a).startsWith("queued(")) return label(f.b) + " equals " + label(f.a);
  return label(f.a) + " " + op + " " + label(f.b);
}

const symbol = { "==": "=", "!=": "≠", "<=": "≤", ">=": "≥", "<": "<", ">": ">" };
const input = (x, event) => typeof x === "string" ? x.replace(/^input(?=\.|$)/, () => event)
  .replace(/\.#(Some|Ok|Err|as_(\w+))(?=\.|$)/g, (_,arm,named) => "." + (named ?? arm)) : x;

export function predicate(f, event) {
  let a = input(f.a, event);
  const b = input(f.b, event);
  if (tagSlot(a)) return tagTest(a,b);
  if (f.op==="forbids") {
    const [x,y,z]=f.values;
    const flag=(name,on)=>on?name:name+" = false";
    return "(if "+flag(a,x)+" and "+flag(b,y)+" then "+flag(input(f.c,event),!z)+")";
  }
  if (f.op === "implies") return "(if " + a + " then " + b + ")";
  if (f.op === "or") return "(" + a + " or " + b + ")";
  if (f.op === "orNot") return "(" + a + " = false or " + b + " = false)";
  if (f.plus) a += " + " + input(f.plus, event);
  return a + " " + symbol[f.op] + " " + b;
}

// Only combine two independently proved inequalities. One bound
// alone says nothing about whether its endpoint can ever be reached.
function exactValues(facts) {
  return facts.flatMap(f => {
    if (Number.isSafeInteger(f.b) && [">=","<="].includes(f.op) && facts.some(g =>
      g.a === f.a && g.b === f.b && g.plus === f.plus && g.op === (f.op === ">=" ? "<=" : ">=")))
      return f.op === ">=" ? [{ ...f, op:"==" }] : [];
    return [f];
  });
}

function describeRule(row) {
  const parts = [], seen = new Set(), facts = exactValues(row.facts);
  // Four distinct forbidden words of one parity leave only the other.
  const words=facts.filter(f=>f.op==="forbids");
  if (words.length===4 && new Set(words.map(f=>f.values.join())).size===4) {
    const {a,b,c}=words[0],parity=f=>f.values.filter(Boolean).length%2;
    if (words.every(f=>f.a===a && f.b===b && f.c===c && parity(f)===parity(words[0]))) {
      const count=parity(words[0])?"zero or two":"one or three";
      parts.push(count+" true flags among "+list([a,b,c].map(k=>input(k,"reply"))));
      words.forEach(f=>seen.add(f));
    }
  }
  for (const f of facts) {
    if (seen.has(f)) continue;
    if ([">=","<="].includes(f.op) && typeof f.b === "number") {
      const other = facts.find(g => g.a === f.a && g.plus === f.plus &&
        g.op === (f.op === ">=" ? "<=" : ">=") && typeof g.b === "number");
      if (other) {
        const [lower,upper] = f.op === ">=" ? [f,other] : [other,f];
        parts.push(lower.b + " ≤ " + predicate(upper, row.event));
        seen.add(other);
        continue;
      }
    }
    parts.push(predicate(f, row.event));
  }
  return parts;
}

// Keep the handler explicit. The same target reached through a different
// event can have entirely different conditions.
function subject(row) {
  const at = row.from ? row.from + " on " + row.event : "init";
  return at + " → " + row.target;
}

function selected(r) {
  const rows = r.prerequisites ?? [];
  const weight = row => (row.kind === "request" ? 100 : row.terminal ? 50 : 0) + row.facts.length;
  const chosen = [], seen = new Set();
  for (const row of rows.toSorted((a,b) => weight(b) - weight(a))) {
    const key = JSON.stringify([row.from, row.event, row.facts]);
    if (seen.has(key) || (row.excluded && r.states.some(s => s.tag === row.target && s.excluded))) continue;
    if (row.excluded) chosen.push(subject(row) + " cannot occur.");
    else {
      const parts = describeRule(row);
      const intro = subject(row) + " requires";
      let line = intro;
      const lines = [];
      for (const [i, part] of parts.entries()) {
        if (part.length + line.length > 95) { lines.push(line); line = " "; }
        line += " " + part + (i + 1 === parts.length ? "." : ",");
      }
      chosen.push([...lines, line].join("\n    "));
    }
    if (!row.excluded) seen.add(key);
  }
  return chosen;
}

function messages(r) {
  const lines = [];
  const missing = r.states.filter(s => s.excluded).map(s => s.tag);
  if (missing.length) lines.push("No fresh path reaches " + list(missing.slice(0, 5)) + ".");
  const single = [];
  for (const { operation, counters, upperBound, withSingleReply } of r.requests) {
    if (withSingleReply) lines.push(operation + " queues at most " + withSingleReply.upperBound +
      " per instance if at most one reply is handled per " + withSingleReply.trigger + " request.");
    const direct = counters.filter(c => c.shift === 0);
    if (upperBound === 0) lines.push("No fresh path queues " + operation + ".");
    if (upperBound === 1) single.push(operation);
    if (upperBound > 1) lines.push("At most " + upperBound + " requests to " + operation + " per instance.");
    for (const [field, group] of Map.groupBy(direct, c => c.field)) {
      lines.push("In " + list(group.map(c => c.state)) + ", " + label(field) + " equals the number of " + operation + " requests queued.");
    }
  }
  const groups = new Map();
  for (const s of r.states) {
    const facts = exactValues(s.facts.filter(f => stateField(f.a)));
    if (!facts.length) continue;
    const text = facts.slice(0, 4).map(describe).join(", ") + (facts.length > 4 ? ", …" : "");
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(s.tag);
  }
  for (const [text, tags] of groups) lines.push("In " + list(tags) + ", " + text + ".");
  if (single.length) lines.push("At most one request " + (single.length > 1 ? "each " : "") + "to " + list(single) + " per instance.");
  return lines;
}

function printSafety(e, log, title = "Selected calculations and value checks", scope = "") {
  if (!e) return;
  if (e.status !== "analyzed") { log("  " + title + " unavailable.", e.error); return; }
  const { total, proved, excluded, clockMargin, stringMargin, open, unsupported } = e.counts;
  if (!total) return;
  const details = [proved + " proved safe"];
  if (clockMargin) {
    const ms = Math.max(...e.sites.map(s => s.marginMs ?? 0));
    details.push(clockMargin + " need a clock margin of up to " + ms + " ms");
  }
  if (stringMargin) details.push(stringMargin + " need a string length bound");
  if (excluded) details.push(excluded + " unreachable");
  if (open) details.push(open + " unresolved");
  if (unsupported) details.push(unsupported + " unsupported");
  log("  " + title + " · " + details.join(", ") + ".");
  if (stringMargin) {
    const rows = e.sites.filter(s => s.status === "string-margin");
    const n = Math.min(...rows.map(s => s.text.maxInput));
    const ms = Math.max(...rows.map(s => s.marginMs ?? 0));
    log("    These joins fit this Node limit if each incoming string has at most " +
      n.toLocaleString("en-US") + " UTF-16 units" + (ms ? " and the clock has " + ms + " ms of margin" : "") + ".");
  }
  const unresolved = new Set(e.sites.filter(s => s.status === "open").map(s => "L" + s.line + " " + s.label));
  if (open) log("    Safety unresolved" + scope + " at " + list([...unresolved].slice(0, 3)) + ".");
  const unmodeled = new Set(e.sites.filter(s => s.kind === "validator" && s.status === "unsupported")
    .map(s => "L" + s.line + " " + s.label));
  if (unmodeled.size) log("    Could not check " + list([...unmodeled].slice(0, 3)) + " against the destination type.");
  const groups = Map.groupBy(e.sites.filter(s => s.requiresQueued), s => JSON.stringify(s.requiresQueued));
  for (const [,rows] of [...groups].slice(0, 2)) {
    const { atLeast, operation } = rows[0].requiresQueued;
    const lines = [...new Set(rows.map(s => "L" + s.line + " " + s.label))];
    log("    Failure at " + list(lines.slice(0, 3)) + " requires at least " +
      BigInt(atLeast).toLocaleString("en-US") + " earlier " + operation + " requests queued in this instance.");
    if (rows.every(s => s.outsideStore === "attempt-id"))
      log("    SQLite runs out of attempt IDs before that calculation can fail. Allocation itself can stop the instance.");
  }
}

export function printInduction(r, log = console.log) {
  if (!r) return;
  if (r.status !== "proved") { log("  Source induction unavailable.", r.error ?? ""); return; }
  const guards=r.guards;
  if (guards?.branches) log("  Compared solver branches with source conditions in "+guards.checked+
    " of "+guards.branches+" branching handlers. This checks the choice of exit only.");
  const a=r.assignments;
  if (a?.fields) log("  Compared "+a.checked+" of "+a.fields+
    " saved or outgoing values with "+(a.task?"the generated task checkpoints":"the source")+". "+a.inactive+
    " inactive on these paths, "+a.open+" open."+(a.unlisted?" Some declarations could not be enumerated.":""));
  const replies=r.localReplyValues;
  if (replies?.fields || replies?.unlisted) log("  Compared "+replies.checked+" of "+replies.fields+
    " local reply fields with the source, including which item receives the answer. "+
    replies.inactive+" inactive, "+replies.open+" open."+
    (replies.unlisted?" Some replies could not be enumerated.":""));
  if (replies?.status==="unverified") log("  Local reply comparison unavailable.",replies.error);
  const v=r.viewProjection;
  if (v?.pairs) log("  Compared "+v.checked+" of "+v.pairs+
    " public reads with the view code, one per transition and view. "+v.infeasible+" impossible, "+
    v.noResult+" without a valid result, "+
    v.open+" open."+(v.unwritten.length?" "+v.unwritten.length+" view arms have no incoming transition.":""));
  if (v?.status==="unverified") log("  Public result comparison unavailable.",v.error);
  printSafety(r.evaluation, log);
  printSafety(r.snapshotEvaluation, log, "Views and migration on declared inputs", " for arbitrary stored values");
  if (r.stats?.unresolved) log("  Some state conjectures were unresolved and discarded. See --json.");
  const t = r.stats?.thresholds;
  if (t?.skipped || t?.unknown || t?.truncated) log("  Some numeric probes were omitted. Bounds may be loose.");
  if (r.stats?.prerequisites?.skipped) log("  Some prerequisites reached the search limit. See --json.");
  const lines = messages(r), rules = selected(r), sends = outgoingMessages(r.outgoing);
  const limits = requestLimitMessages(r.requestLimits, r.outgoing);
  if (r.requestLimits?.status === "unverified") log("  Numeric request limits unavailable.", r.requestLimits.error);
  if (r.outgoing?.status === "unverified") log("  Outgoing equations unavailable.", r.outgoing.error);
  if (r.outgoing?.stats?.truncated) log("  Some outgoing fields reached the comparison limit.");
  if (!lines.length && !rules.length && !sends.length && !limits.length) return;
  log("  Proved on successful steps from a fresh start, using Z3");
  for (const l of lines.slice(0, 5)) log("    " + l);
  for (const l of sends.slice(0, 2)) log("    " + l);
  for (const l of limits.slice(0, 2)) log("    " + l);
  for (const l of rules.slice(0, 3)) log("    " + l);
  if (lines.length > 5 || rules.length > 3 || sends.length > 2 || limits.length > 2) log("    More proved facts in --json.");
}

function implies(g, f) {
  // Three-field clauses are compared in redundantBoolean, including
  // the third name and the polarity of each flag.
  if (f.op==="forbids" || g.op==="forbids") return f===g;
  if (g.a !== f.a || g.plus !== f.plus || g.shift !== f.shift) return false;
  if (g.b === f.b) {
    if (g.op === f.op) return true;
    if (g.op === "==" && ["<=",">="].includes(f.op)) return true;
    if (g.op === "<" && ["<=","!="].includes(f.op) || g.op === ">" && [">=","!="].includes(f.op)) return true;
  }
  return Number.isSafeInteger(f.b) && Number.isSafeInteger(g.b) && g.op === f.op &&
    (f.op === "<=" && g.b < f.b || f.op === ">=" && g.b > f.b);
}

function compareRules(old, next, added) {
  const changes = [];
  for (const before of (old.prerequisites ?? []).toSorted((a,b) => Number(b.kind === "request") - Number(a.kind === "request"))) {
    const state = next.states.find(s => s.tag === before.from);
    if (before.excluded || state?.excluded || before.from && !state) continue;
    const after = (next.prerequisites ?? []).find(r => r.from === before.from && r.event === before.event &&
      r.kind === before.kind && r.target === before.target);
    if (after?.excluded) continue;
    const now = [...(after?.facts ?? []), ...(state?.facts ?? [])];
    for (const f of before.facts) {
      if (now.some(g => implies(g, f))) continue;
      if (redundantBoolean(f,now)) continue;
      changes.push({ kind: added ? "additional-prerequisite" : "prerequisite", basis: "source",
        subject: subject(before), fact: f, lines: added ? before.lines : after?.lines,
        text: (added ? "New proof of " : "Lost proof of ") + predicate(f, before.event) });
    }
  }
  return changes;
}

// This is a comparison of upper bounds. A higher bound need never be reached.
function requestChanges(old, next) {
  const changes = [];
  for (const a of old.requests) {
    const b = next.requests.find(r => r.operation === a.operation);
    if (!b || a.upperBound === null || (b.upperBound !== null && b.upperBound <= a.upperBound)) continue;
    changes.push({ kind: "request-bound", basis: "source", subject: a.operation,
      from: a.upperBound, to: b.upperBound, fact: { a: "queued(" + a.operation + ")", op: "<=", b: a.upperBound },
      text: b.upperBound === null ? "Lost proof of at most " + a.upperBound + " requests per instance"
        : "Proved upper bound on queued requests changed from " + a.upperBound + " to " + b.upperBound });
  }
  return changes;
}

export function inductionChanges(old, next) {
  if (old?.status !== "proved" || next?.status !== "proved") return [];
  const changes = [...requestChanges(old, next), ...rankingChanges(old.ranking, next.ranking)];
  for (const previous of old.states) {
    const current = next.states.find(s => s.tag === previous.tag);
    if (!current || current.excluded || previous.excluded) continue;
    for (const f of previous.facts) {
      if (!stateField(f.a) && !(f.op === "==" && f.shift === 0)) continue;
      const kept = current.facts.some(g => implies(g, f));
      if (!kept) changes.push({ kind: "induction", basis: "source", subject: current.tag, fact: f,
        text: "No longer proved that " + describe(f) });
    }
  }
  return [...requestLimitChanges(old, next), ...changes, ...compareRules(old, next, false),
    ...outgoingChanges(old.outgoing, next.outgoing)];
}

// A stricter threshold can also be a regression. Keep new proofs separate
// from the earlier guarantees which could no longer be established.
export function newPrerequisites(old, next) {
  if (old?.status !== "proved" || next?.status !== "proved") return [];
  return compareRules(next, old, true);
}
