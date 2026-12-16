// A partial result must never look like the complete verification run.
export const groups = ["programs", "analysis", "recovery"];

export function selection(args) {
  if (!args.length) return groups;
  if (args.length === 2 && args[0] === "--group" && groups.includes(args[1])) return [args[1]];
  throw new Error("Use npm run verify or npm run verify -- --group " + groups.join("|"));
}

export async function runGroups(checks, selected) {
  if (Object.keys(checks).length !== groups.length || !groups.every(k => typeof checks[k] === "function"))
    throw new Error("Verification groups do not match their implementations");
  for (const name of selected) await checks[name]();
}

export function partialSummary(group, results, full) {
  const failed = results.filter(r => !r.ok);
  const label = "## Gamma verification · " + group + " only";
  const note = "A complete run also requires " + groups.filter(k => k !== group).join(" and ") + ".";
  const heading = label + "\n\n" + note + "\n\n";
  // Only the programs group produces the model and policy tables.
  if (group === "programs") return heading + full(results).replace(/^## Gamma verification\n+/, "");
  const status = failed.length ? "**Failed** · " + failed.map(r => r.name).join(", ") :
    "**Passed** · " + results.length + " checks";
  return heading + status + "\n\n" + results.map(r => "- " + (r.ok ? "PASS" : "**FAIL**") + "  " + r.name).join("\n") + "\n";
}
