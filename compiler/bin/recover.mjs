import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describeRecovery } from "./model/recovery-text.mjs";
import { Unsupported } from "./model/recovery.mjs";
import { experiment } from "./model/recovery-search.mjs";

const [compiler, file, ...args] = process.argv.slice(2);
const report = {
  schema: 1, file, status: "invalid",
  limits: [
    "Generated arguments, caller events and replies. No live service. Existing protocol checks stay on.",
    "One caller and recovery owner. SIGKILL tests process failure. Power loss is outside this test.",
    "Ordinary samples merge similar frames and try two values at most per reply tag. Only one sibling varies at a time.",
    "Spare cases can replay a missing operation one request at a time, or hold other reads while one answer and one timer issue a single write. No local peers.",
    "The case budget includes extra positions among concurrent writes on the same route when space permits.",
    "When a read causes a new write on the interrupted route, extra samples can echo scalar fields nested in the read.",
    "Redelivery uses the original event ID. For a single program waiting after a lost write reply, extra samples try one new caller.",
    "The search keeps the first repeat. Some cold copies continue one more pump if the same write left work pending.",
    "The clock starts at zero and can jump to a timer. No network timing, concurrent owners or proof of progress.",
  ],
};
let out;
try {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" }, out: { type: "string" }, peer: { type: "string" } } });
  if (values.out !== undefined) { mkdirSync(values.out); out = values.out; }
  await experiment(compiler, file, report, values.peer);
  report.status = "sampled";
} catch (error) {
  report.message = error.message;
  if (error instanceof Unsupported) report.status = "unsupported";
  else if (report.program) report.status = "failed";
  process.exitCode = 1;
}

if (report.local) {
  report.limits.push(
    "One caller per Writer batch. No concurrent caller, second batch member or independent Writer inputs.",
    "Sample verifier accepts the unmodified response to a single Writer request containing the queued subject.",
    "This checks the local handoff only. It cannot establish that a service has authority or recorded the claimed outcome.",
  );
}
if (report.cases?.some(c => c.interrupted)) {
  if (report.cases.some(c => c.interrupted?.kind.split(".").length === 3))
    report.limits.push("Named lanes select reply handlers. Recipient counts combine all lanes of each method.");
  report.limits.push(
    "Ordinary recipients record every write. Exact deduplication stores one row per operation and payload.",
    "Replies are hypothetical and independent of the records. A repeated write may be intentional.",
    "Delayed delivery samples require one in-flight write and a payload-free read answer on that service. No local peers. No meaning is assigned to the answer or request key.",
    "The original arrives after completion or after a second write leaves the caller waiting. The recipient applies no deadline.",
  );
}
if (report.cases?.some(c=>c.recovery?.receiptPrefixes)) report.limits.push(
  "Spare nested echo slots try one immediate lookup after a lost write answer on the same service. No local peers.",
  "A receipt can embed one uniquely typed record argument and one free string. The samples do not establish lookup identity or provider behavior.",
);
const data = JSON.stringify(report, null, 2);
if (out) writeFileSync(join(out, "report.json"), data + "\n", { flag: "wx" });
if (args.includes("--json")) console.log(data);
else {
  console.log(report.status.toUpperCase(), "recovery for", report.program ?? file);
  if (report.message) console.log(" ", report.message);
  if (report.status === "sampled") describeRecovery(report);
  for (const gap of report.gaps ?? []) console.log("  Gap ·", gap);
  for (const limit of report.limits) console.log(" ", limit);
}
