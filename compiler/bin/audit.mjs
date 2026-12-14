import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { defineOutcome } from "../../runtime/src/outcome.ts";

const args = process.argv.slice(3);
const load = file => JSON.parse(readFileSync(file, "utf8"));
let report;
try {
  const { positionals, values } = parseArgs({ args, allowPositionals: true,
    options: { json: { type: "boolean" }, require: { type: "string" } } });
  if (positionals.length !== 2) throw Error("Expected an outcome file and a history file");
  const contract = defineOutcome(load(positionals[0]));
  if (values.require !== undefined && values.require !== contract.name) throw Error("Missing required outcome " + values.require);
  report = { schema: 1, name: contract.name, ...contract.audit(load(positionals[1])) };
  process.exitCode = { matched: 0, violated: 1, inconclusive: 2 }[report.status];
} catch (error) {
  report = { schema: 1, status: "invalid", message: error.message };
  process.exitCode = 3;
}
if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(report.status.toUpperCase(), report.name ?? report.message);
  for (const item of [...report.problems ?? [], ...report.gaps ?? []]) {
    console.log(" ", item.operation ?? "", item.reason);
    if ("expected" in item) console.log("  Expected", JSON.stringify(item.expected));
    if ("actual" in item) console.log("  Observed", JSON.stringify(item.actual));
  }
}
