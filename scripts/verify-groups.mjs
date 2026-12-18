// A partial result must never look like the complete verification run.
export const groups = ["models", "applications", "inference", "reviews", "recovery"];

// Preserve the coverage of the two existing local commands.
const combined = new Map([
  ["programs", ["models", "applications"]],
  ["analysis", ["inference", "reviews"]]
]);

export function selection(args) {
  if (!args.length) return groups;
  if (args.length === 2 && args[0] === "--group" && groups.includes(args[1])) return [args[1]];
  if (args.length === 2 && args[0] === "--group" && combined.has(args[1])) return combined.get(args[1]);
  throw new Error("Use npm run verify or npm run verify -- --group " + [...groups,...combined.keys()].join("|"));
}

export async function runGroups(checks, selected) {
  if (Object.keys(checks).length !== groups.length || !groups.every(k => typeof checks[k] === "function"))
    throw new Error("Verification groups do not match their implementations");
  for (const name of selected) await checks[name]();
}

export function partialSummary(group, results, full) {
  const failed = results.filter(r => !r.ok);
  const label = "## Gamma verification · " + group + " only";
  const included = selection(["--group",group]);
  const missing = groups.filter(k => !included.includes(k));
  const note = "A complete run also requires " + new Intl.ListFormat("en").format(missing) + ".";
  const heading = label + "\n\n" + note + "\n\n";
  // Only the models job produces the model and policy tables.
  if (included.includes("models")) return heading + full(results).replace(/^## Gamma verification\n+/, "");
  const status = failed.length ? "**Failed** · " + failed.map(r => r.name).join(", ") :
    "**Passed** · " + results.length + " checks";
  return heading + status + "\n\n" + results.map(r => "- " + (r.ok ? "PASS" : "**FAIL**") + "  " + r.name).join("\n") + "\n";
}

// A single file can launch several solvers and processes with deadlines.
// Keep the same file list and the same per-test budgets on larger machines.
export function testArguments(args, cores) {
  if (args[0] !== "--test" || args.some(a => a === "--test-concurrency" || a.startsWith("--test-concurrency=")))
    return args;
  const files = Math.min(4, Math.max(1, cores - 1));
  return ["--test", "--test-concurrency=" + files, ...args.slice(1)];
}
