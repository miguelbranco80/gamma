// One terminal ticket can expose more than one public version. Ask about
// disagreement on a shared field, never assume the versions owe equality.
// Intermediate answers can evolve deliberately (e.g. Posted vs Pending).
import { ArithmeticError, ContractError, ProtocolError, RefinementError, sameValue } from "../../../runtime/src/index.ts";
import { requireThat, wireKey } from "./load.mjs";
import { enforcedProgram, supported } from "./compare-rules.mjs";
import { revisit } from "./compare-revisit.mjs";
import { advance } from "./decision-model.mjs";
import { recoveryRole } from "./outgoing-recovery.mjs";

const limits = { fields: 64, attemptsPerField: 3 };

function shared(paths) {
  const fields = new Map(), scalar = new Set(paths.filter(s => !s.includes(".")));
  for (const name of paths) {
    const [view, field, suffix] = name.split(".");
    if (!field || suffix || scalar.has(view)) continue;
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(view);
  }
  const pairs = [];
  for (const [field, versions] of fields) {
    versions.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    for (let i = 1; i < versions.length; i++) {
      pairs.push({ field, older: versions[i - 1], newer: versions[i] });
    }
  }
  return pairs;
}

function difference({ field, older, newer }, views) {
  const key = wireKey(field);
  const before = views[older]?.[key], after = views[newer]?.[key];
  requireThat(before !== undefined && after !== undefined, "Missing shared ticket field " + field);
  if (!sameValue(before, after)) return { field, older, newer, before, after };
}

// Revalidate the complete typed trace with the program's own rules. A
// hypothetical local reply still says nothing about the actual peer.
function repeat(p, bounds, row, trace) {
  try {
    return revisit([p], bounds, trace, ([prev], input, i) => {
      const { observation, frame } = advance(p, prev, input);
      if (!frame) return { blocked: true };
      if (observation.done && i === trace.length - 1) {
        return { change: difference(row, observation.views) };
      }
      return { frames: [frame], done: observation.done };
    }).change;
  } catch (error) {
    if (![ContractError, ProtocolError, RefinementError, ArithmeticError].some(e => error instanceof e)) throw error;
  }
}

export function ticketAnswers(paths) {
  const sharedFields = shared(paths);
  if (!sharedFields.length) return;
  const fields = sharedFields.slice(0, limits.fields), seeds = fields.map(() => []);
  let terminals = 0;
  return {
    observe(views, trace) {
      terminals++;
      for (const [i, field] of fields.entries()) {
        if (seeds[i].length >= limits.attemptsPerField) continue;
        const pair = difference(field, views);
        if (pair) seeds[i].push({ pair, trace });
      }
    },
    async replay(compiler, file, digest, bounds) {
      const result = { status: "unverified", fields, omitted: sharedFields.length - fields.length,
        terminals, limits, candidates: seeds.filter(s => s.length).length, tried: 0, questions: [],
        scope: "Same field on the same terminal ticket across adjacent versions declaring it. " +
          "Search omits owner rules. Questions replay with guards on and synthetic inputs, including local replies. " +
          "Versions can intentionally differ. Agreement does not establish correctness." };
      if (!terminals) return { ...result, status: "unreached" };
      try {
        if (result.candidates) {
          const probe = await enforcedProgram(compiler, file);
          requireThat(probe.info.digest === digest, "Program changed before ticket comparison");
          supported([probe]);
          const plain = await enforcedProgram(compiler, file, probe);
          for (const group of JSON.parse(JSON.stringify(seeds))) {
            for (const { pair, trace } of group) {
              result.tried++;
              const repeated = repeat(plain, bounds, pair, trace);
              if (!repeated) continue;
              requireThat(sameValue(repeated, pair), "Ticket difference changed on replay");
              result.questions.push({ ...pair, trace, replayed: true });
              break;
            }
          }
        }
        result.status = "sampled";
      } catch (error) { result.error = error.message; }
      return result;
    },
  };
}

// Independently inspect actual SQLite outcomes, including the bound local
// peer. Each question points to one complete outcome in the recovery report.
export function ticketRecovery(runs, recovery) {
  const fields = runs?.ticketAnswers?.fields;
  if (!fields || recovery?.status !== "sampled") return;
  try {
    const role = recoveryRole(runs.program, recovery);
    if (role === "writer") return;
    const found = new Map();
    let terminals = 0;
    for (const [caseIndex, c] of recovery.cases.entries()) {
      for (const [outcomeIndex, o] of c.recovery.outcomes.entries()) {
        if (o.reason !== "terminal") continue;
        terminals++;
        for (const field of fields) {
          if (found.has(field)) continue;
          const pair = difference(field, o.views);
          if (pair) found.set(field, { ...pair, caseIndex, outcomeIndex });
        }
      }
    }
    return { status: terminals ? "sampled" : "unreached", role, terminals, questions: [...found.values()] };
  } catch (error) { return { status: "unverified", error: error.message }; }
}

export function printTicketQuestions(runs, recovered, log = console.log) {
  const evidence = recovered?.questions?.length ? recovered : runs?.ticketAnswers;
  if (!evidence?.questions?.length) return;
  const [first] = evidence.questions;
  const value = v => {
    const text = JSON.stringify(v);
    return text.length > 100 ? text.slice(0, 99) + "…" : text;
  };
  const where = first.replayed ? "one simulated completion" : "SQLite recovery case " + (first.caseIndex + 1);
  log("  In", where + ",", first.older + "." + first.field, "returned", value(first.before),
    "and", first.newer + "." + first.field, "returned", value(first.after) + ". Was that intentional?");
}
