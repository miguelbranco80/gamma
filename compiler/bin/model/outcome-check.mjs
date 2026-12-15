import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTlc, tlcSummary } from "../../tlc.mjs";
import { requireThat, same } from "./load.mjs";

export const invariants = ["AuthorizedWrite", "AuthorizedLookup", "AtMostOnce", "AuthorizedCommit",
  "DeclaredResult", "HonestConfirmation"];
export const config = ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE",
  ...invariants.map(name => "INVARIANT " + name)].join("\n") + "\n";
export const template = readFileSync(new URL("./Outcome.tla.in", import.meta.url), "utf8");

export function render(rule, tables) {
  // There is no source interpolation of field names, IDs, text or receipts.
  const values = [];
  const token = value => {
    const found = values.findIndex(other => same(value, other));
    return found < 0 ? values.push(value) : found + 1;
  };
  const seq = items => "<<" + items.join(",\n    ") + ">>";
  const frames = tables.map((table, index) => {
    const plan = rule.examples[index];
    const confirmed = token(plan.confirmed);
    const results = [confirmed, ...plan.unresolved.map(token)].join(", ");
    const nodes = table.map(f => {
      const inputs = (f.inputs ?? []).map(({ to }, i) => `[label |-> "Input${i + 1}", dest |-> ${to}]`);
      return `[kind |-> "${f.kind}", value |-> ${token(f.value)}, inputs |-> ${seq(inputs)}, ` +
        `success |-> ${f.success ?? 0}, timeout |-> ${f.timeout ?? 0}, crash |-> ${f.crash ?? 0}, missing |-> ${f.missing ?? 0}]`;
    });
    return `[write |-> ${token(plan.write.request)}, lookup |-> ${token(plan.lookup.request)}, confirmed |-> ${confirmed}, results |-> {${results}}, frames |-> ${seq(nodes)}]`;
  });
  const inputs = "Idempotent == " + (rule.recipient === "idempotent" ? "TRUE" : "FALSE") + "\nCases == " + seq(frames);
  return { source: template.replace("@INPUTS@", inputs), values };
}

function path(log, tables) {
  const trace = [];
  for (const part of log.split(/^State \d+: /m).slice(1)) {
    const field = key => new RegExp("/\\\\ " + key + " = (.+)").exec(part)?.[1];
    const example = Number(field("example")), pc = Number(field("pc"));
    const node = tables[example - 1]?.[pc - 1];
    requireThat(node, "TLC trace is missing a sampled decision");
    let action = JSON.parse(field("last"));
    if (action === "Init") continue;
    let at = node.at;
    if (/^Input\d+$/.test(action)) {
      const prev = tables[example - 1][trace.at(-1).pc - 1];
      const edge = prev.inputs?.[Number(action.slice(5)) - 1];
      requireThat(edge?.to === pc, "TLC trace has an unknown input");
      action = edge.event;
      at = edge.at;
    }
    trace.push({ example, pc, action, at, operation: node.op, value: node.value,
      commits: JSON.parse(field("rows").replace("<<", "[").replace(">>", "]")).length });
  }
  return trace;
}

export function check(dir, rule, tables) {
  const { source, values } = render(rule, tables);
  writeFileSync(join(dir, "frames.json"), JSON.stringify({ values, tables }, null, 2) + "\n");
  writeFileSync(join(dir, "Outcome.tla"), source);
  writeFileSync(join(dir, "Outcome.cfg"), config);
  const jar = resolve(process.env.TLC_JAR ?? fileURLToPath(new URL("../../../tools/tla2tools.jar", import.meta.url)));
  const p = runTlc(["-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC", "-workers", "1",
    "-fp", "0", "-seed", "1", "-cleanup", "-config", "Outcome.cfg", "Outcome.tla"],
    { cwd: dir, encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
  const log = (p.stdout ?? "") + (p.stderr ?? "");
  writeFileSync(join(dir, "tlc.log"), log);
  if (p.error) throw p.error;
  const { success, states } = tlcSummary(log, p.status);
  if (success) return { states };
  const violation = /Error: Invariant (\w+) is violated\./.exec(log)?.[1];
  if (invariants.includes(violation) && p.status > 0 && states > 0) {
    const trace = path(log, tables);
    if (trace.length) return { states, violation, trace };
  }
  throw Error("TLC did not establish an outcome verdict. " + log.slice(-700));
}
