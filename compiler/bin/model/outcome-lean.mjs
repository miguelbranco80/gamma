import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { hash, requireThat, same } from "./load.mjs";

const template = readFileSync(new URL("./Concat.lean.in", import.meta.url), "utf8");
const bundled = resolve(import.meta.dirname, "../../../tools/lean-4.22.0/bin/lean");

// Use only closed syntax and decimal numbers. No identifiers, quoted
// strings, comments or tactics from the input file enter the proof.
export function certificate(checks) {
  const symbols = [], goals = [];
  let source = template;
  function render(term) {
    const [kind, x, y] = term;
    if (kind === "+") return "(.cat " + render(x) + " " + render(y) + ")";
    if (kind === "lit") {
      // JavaScript append acts on UTF-16 code units, including surrogate pairs.
      const units = Array.from({ length: x.length }, (_, i) => x.charCodeAt(i));
      return "(.text [" + units.join(",") + "])";
    }
    requireThat(kind === "arg" || kind === "input", "Unknown Lean input");
    let index = symbols.findIndex(saved => same(saved, term));
    if (index < 0) index = symbols.push(term) - 1;
    return "(.input " + index + ")";
  }
  for (const { name, op, field, expected, sites } of checks) {
    // Assign indices from the owner's expression before rendering the client.
    const right = render(expected);
    for (const { line, term } of sites) {
      const goal = "site_" + (goals.length + 1);
      goals.push({ goal, name, op, field, line });
      source += "\ntheorem " + goal + " (rho : Nat → List Nat) :\n" +
        "    evaluate rho " + render(term) + " =\n    evaluate rho " + right + " := by\n" +
        "  apply agree\n  rfl\n\n#print axioms " + goal + "\n";
    }
  }
  return { source, symbols, goals };
}

export function prove(dir, checks, required) {
  const names = required.map(k => k.slice("LeanConcat_".length));
  const selected = checks.filter(c => names.includes(c.name));
  for (const name of names) requireThat(selected.some(c => c.name === name && c.sites.length),
    "LeanConcat_" + name + " needs a declared concatenation with a send site");
  const { source, symbols, goals } = certificate(selected);
  writeFileSync(join(dir, "Concat.lean"), source);
  const tool = process.env.LEAN || (existsSync(bundled) ? bundled : "lean");
  const lean = tool.includes("/") && !isAbsolute(tool) ? resolve(tool) : tool;
  const run = args => spawnSync(lean, args, { cwd: dir, encoding: "utf8", timeout: 90000 });
  const version = run(["--version"]);
  requireThat(version.status === 0 && /^Lean \(version 4\.22\.0,/.test(version.stdout),
    "LeanConcat requires Lean 4.22.0. Run npm run tools:lean or set LEAN to that executable.");
  const result = run(["-DwarningAsError=true", "Concat.lean"]);
  const log = (result.stdout ?? "") + (result.stderr ?? "");
  writeFileSync(join(dir, "Concat.log"), log);
  const expected = ["agree", ...goals.map(g => g.goal)].map(g => "'" + g + "' does not depend on any axioms");
  requireThat(result.status === 0 && same(log.trim().split(/\r?\n/), expected),
    "Lean failed to confirm the required string equations without axioms. " +
    (result.error?.message ?? log.slice(0, 300)));
  return { required, symbols, goals, axioms: [], tool: version.stdout.trim(),
    template: hash(template), source: hash(source), log: hash(log) };
}
