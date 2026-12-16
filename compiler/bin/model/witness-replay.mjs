// Called directly by the verifying compiler with the lowered client
// and witness expressions. Never read a report, adapter or owner example.
import { readFileSync } from "node:fs";
import { enforcedProgram } from "./compare-rules.mjs";
import { hash, requireThat } from "./load.mjs";
import { conflict } from "./witness-store.mjs";
import { bounds, search } from "./witness-search.mjs";
import { violation, violationConflict, violationSummary } from "./invariant-replay.mjs";

const scope = [
  "One generated execution with simulated time and hypothetical external replies. This does not establish any recipient commit.",
  "A replay matches event order, action kinds, state tags and projected public answers. It need not take the same hidden branch.",
  "The requirement is checked at the committed endpoint after immediate replays. A search miss leaves reachability open.",
  "A local reply requires the Writer to relay an accepted external reply for the original subject. This samples a host assumption.",
];

function describe(row) {
  if (row.status === "disagreement") return "SQLite reached " + row.conflict + " despite a source exclusion.";
  if (row.status === "unsupported") return "SQLite cannot sample this path. See --json for the limitation.";
  if (row.status === "unavailable") return "SQLite sampling unavailable. See --json for details.";
  if (row.status === "unreplayed") return "No SQLite example in the bounded search. Reachability remains open.";
  const { trace, state } = row.observed;
  const extra = [row.reclaims?.length && "reclaimed read", row.reboots?.length && "database reopen",
    row.local && "two callers and a Writer"].filter(Boolean);
  const kind = row.status === "replayed" ? "SQLite matched the model path" : "SQLite satisfied the witness on a different path";
  return kind + " at " + state + " (" + trace.at(-1).atMs + " ms" +
    (extra.length ? ", " + extra.join(", ") : "") + ").";
}

const [compiler,file] = process.argv.slice(2);
const { client, linear, witnesses } = JSON.parse(readFileSync(0,"utf8"));
const digest = hash(client);
let build;
for (const [i,w] of witnesses.entries()) {
  let row;
  const failed = w.status === "violated" && w.name.startsWith("Inv_");
  try {
    requireThat(failed || (w.status === "reached" && w.sourceCheck?.status !== "refuted"),
      "Expected a failed invariant or open model witness");
    if (i >= 64) throw Error("Reached the limit of 64 witness samples");
    build ??= enforcedProgram(compiler,file);
    const p = await build;
    requireThat(p.info.digest === digest && (!w.sourceCheck?.digest || w.sourceCheck.digest === digest),
      "Generated program differs from verification");
    const needs = q => q[0] === "linear" || q[0] === "holds" ||
      q.slice(1).some(x=>Array.isArray(x) && needs(x));
    const program = needs(w.term) ? { ...p,linear } : p;
    row = failed ? await violation(compiler,file,program,w) : await search(compiler,file,program,w.term,w);
    if (program.linear) row.linearTypes = linear;
    if (row.status === "replayed" || row.status === "other-execution") {
      requireThat(row.proof.holds === !failed && row.proof.atoms.length && row.observed.trace.length,
        "Missing committed execution evidence");
      const impossible = (failed ? violationConflict : conflict)(row.observed,w.sourceCheck);
      if (impossible) row = { ...row, status:"disagreement", conflict:impossible };
    }
  } catch (e) {
    row = { status:"unavailable", term:w.term, reason:e.message };
  }
  const summary = failed ? violationSummary(row,w.sourceCheck) : describe(row);
  const { status, ...details } = row;
  const data = JSON.stringify({ status, summary, digest, bounds, scope, ...details });
  process.stdout.write([w.name,status,summary,data].join("\t")+"\n");
}
