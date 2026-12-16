// On executable prefixes, check the necessary facts used by the
// recurrence proof. A finite execution cannot validate fairness or
// prove the absence of an infinite one.
import { same } from "./load.mjs";

function covers(possible, actual) {
  // Some sends are conditional. Removing one occurrence at a time
  // also catches two actual sends covered by one nominal send.
  const copy = [...possible];
  for (const key of actual) {
    const i = copy.indexOf(key);
    if (i < 0) return false;
    copy.splice(i, 1);
  }
  return true;
}

const key = (from, event, to) => JSON.stringify([from, event, to]);

function capacity(b, tag, vars, observed) {
  if (tag === null) return b.upper;
  if (!b.active.includes(tag)) return 0;
  if (!b.variable?.includes(tag)) return b.upper;
  const flag = observed(vars, b.field);
  if (typeof flag === "boolean") return flag === b.extraWhen ? 2 : 1;
}

export function rankingAudit(proof, observed, stats) {
  if (!proof?.steps) return;
  const totals = stats.ranking = { routes: 0, ambiguous: 0, measures: 0, strict: 0, balances: 0, links: 0 };
  const cases = proof.absence?.cases ?? [];
  if (cases.length) Object.assign(totals, { budgets: 0, matched: 0 });
  const links = new Map(proof.sequence.links.map(row => [row.id, row]));
  const last = Symbol("possible previous routes");
  const choices = Map.groupBy(proof.steps, s => key(s.from, s.event, s.to));
  const terminal = new Set(proof.terminals);
  const replies = new Set(proof.assumptions.filter(a => a.kind === "reply").map(a => a.operation));
  const timers = new Set(proof.assumptions.filter(a => a.kind === "timer").map(a => a.event));
  return ({ from, event, handled, entered, next, sends, alarms }, prior, counts) => {
    const problem = { check: "ranking", from, event: event?.kind, to: next.tag };
    if (handled && timers.has(event.kind)) {
      const k = "handledAlarm(" + event.kind + ")";
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (counts.get(k) > (counts.get("armed(" + event.kind + ")") ?? 0)) {
        return { ...problem, reason: "Handled alarm without arming credit" };
      }
      totals.balances++;
    }
    for (const name of alarms) {
      const k = "armed(" + name + ")";
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const answers = [];
    for (const c of cases) {
      const a = handled && from === c.from && c.answers.find(x => x.event === event.kind);
      let match = !!a;
      for (const f of a?.when ?? []) {
        const left = observed(prior,f.a), right = observed(prior,f.b);
        if (left === undefined || right === undefined || f.op !== "==") {
          return { ...problem, reason:"Could not evaluate the counted reply", fact:f };
        }
        if (left !== right) match = false;
      }
      if (match) { answers.push(a); totals.matched++; }
      if (!c.budget) continue;
      if (c.budget.replyCredit && !replies.has(c.operation)) {
        return { ...problem, reason:"Missing premise for counting handled replies" };
      }
      const before = capacity(c.budget, from, prior, observed);
      const after = capacity(c.budget, next.tag, { saved:next.value }, observed);
      const issued = c.budget.replyCredit ? sends.filter(o => o === c.operation).length : 0;
      const consumed = c.budget.replyCredit && handled && event.kind.startsWith(c.operation + "::") ? 1 : 0;
      if (!(after + Number(match) + issued <= before + consumed)) {
        return { ...problem, reason:"Reply count exceeded its remaining bound", before, after, match };
      }
      totals.budgets++;
    }
    if (!handled) return;
    const route = event.kind.split("::")[0];
    if (event.kind.includes("::") && replies.has(route)) {
      if ((counts.get("handled(" + route + ")") ?? 0) >= (counts.get("queued(" + route + ")") ?? 0)) {
        return { ...problem, reason: "Handled reply without request credit" };
      }
      totals.balances++;
    }
    if (terminal.has(next.tag)) return;
    const candidates = (choices.get(key(from, event.kind, next.tag)) ?? []).filter(s =>
      !s.excluded && s.entered === entered && same(s.alarms, alarms) && covers(s.possibleSends, sends));
    // Keep every explanation of the last handled transition. Arbitrarily
    // picking one can make an immediate FIFO replay appear impossible.
    const previous = counts.get(last), matches = [];
    let difference;
    for (const candidate of candidates) {
      if (answers.some(a => !a.compatible.includes(candidate.id))) continue;
      if (candidate.cut) {
        const { field, except, equals } = candidate.cut;
        const n = observed(prior, field);
        if (!Number.isSafeInteger(n) || (except ? except.includes(n) : n !== equals)) continue;
      }
      const link = links.get(candidate.id);
      if (link) {
        totals.links++;
        if (previous ? !previous.some(id => link.after.includes(id)) : !link.initial) continue;
      }
      let comparisons = 0, strict = 0, valid = true;
      for (const m of proof.measures) {
        if (!m.covered.includes(candidate.id)) continue;
        const amount = v => !m.bit ? v : typeof v === "boolean" ? Number(v) : undefined;
        const a = amount(observed(prior, m.field)), b = amount(observed({ saved: next.value }, m.field));
        const marker = m.strict.find(item => item.id === candidate.id);
        const up = m.direction === "increasing";
        const limit = marker && observed(prior, marker.bound);
        const monotone = Number.isSafeInteger(a) && Number.isSafeInteger(b) && (up ? b >= a : b <= a);
        if (!monotone || (marker && (a === b || !Number.isSafeInteger(limit) || (up ? a > limit : a < limit)))) {
          difference = { field: m.field, direction: m.direction, before: a, after: b, limit };
          valid = false;
          break;
        }
        comparisons++;
        if (marker) strict++;
      }
      if (!valid) continue;
      matches.push(candidate.id);
      totals.measures += comparisons;
      totals.strict += strict;
    }
    if (matches.length) {
      counts.set(last, matches);
      totals.routes++;
      totals.ambiguous += Number(matches.length > 1);
      return;
    }
    return { ...problem, reason: "No compatible source route for recurrence proof", sends, alarms, ...difference };
  };
}
