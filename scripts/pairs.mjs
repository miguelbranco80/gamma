// Public policy and recipient assumptions are separate review inputs.
// A correct interpreter running a different problem is insufficient evidence.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";

export const pairs = [
  {
    name: "payments", dir: "04-bench/exp4-payments", caller: "payout-v2", worker: "writer",
    invariants: ["PaidHasEntry", "NegativeHasNoPosting"], outcomes: { BothPaid: ["Paid", "Paid"] },
    intent: "2bebd2807ece6ca5a27e081f3d5fc4a218ce7b4a618e2b4061b9ded1904814ea",
    policy: "671a26bbbc0a50571ca2f7eb1f725ffcf012cd8a8f3ec80a24b102b111899881",
    recipient: "bfeabab15271e0f639b8312003db1d34cb77cacefed4ae76b0afdeedd1249f7a",
  },
  {
    name: "publisher", dir: "04-bench/exp5-publish", caller: "publish", worker: "indexer",
    invariants: ["OneWinner", "PublishedHasRevision", "ConflictHasWinner"],
    outcomes: { FirstWins: ["Published", "Conflict"], SecondWins: ["Conflict", "Published"] },
    intent: "152913348dba5784185b44200cf6e5ee2f3e196c2a301c15ab3433c2be7cb518",
    policy: "996b2c23ed8fd672351627a5f9f9318e3d0a26a82e2be00715e2346813d65a3c",
    recipient: "3ebd9fa430b41a44114d40b896d8b097bc5272482251279bc60a2e02f6d5b93a",
  },
];

export const controls = {
  "wrong-head": ["sample-mismatch", "queued_item"],
  "wrong-channel": ["sample-mismatch", "write_queued"],
  "missing-property": ["invalid", "Unstated"],
  "lost-write": ["counterexample", "Completes"],
  "false-winner": ["counterexample", "OneWinner"],
  "no-commit-progress": ["counterexample", "Completes"],
  "no-present-object": ["unverified", "Batch12"],
  "reverse-queue": ["counterexample", "Ownership"],
};

export function histories(pair) {
  return ["Batch12", "Batch21", "SeparateBatches", ...Object.keys(pair.outcomes)];
}

export function replayCoverage(pair, report, tables) {
  const expected = histories(pair);
  if (!isDeepStrictEqual(Object.keys(report.witnesses).sort(), expected.sort()) ||
      !isDeepStrictEqual(Object.keys(report.replayed).sort(), expected)) return false;
  for (const name of expected) {
    const trace = report.witnesses[name];
    if (!trace.length || trace.length !== report.replayed[name]) return false;
    const last = trace.at(-1);
    if (name === "Batch12" || name === "Batch21") {
      if (last.event !== "Flush" || !isDeepStrictEqual(last.active, name === "Batch12" ? [1, 2] : [2, 1])) return false;
    } else if (name === "SeparateBatches") {
      const flushes = trace.filter(step => step.event === "Flush");
      if (flushes.length !== 2 || flushes.some(step => step.active.length !== 1) ||
          !isDeepStrictEqual(flushes.flatMap(step => step.active).sort(), [1, 2]) || last.event !== "Flush") return false;
    } else {
      const views = last.pc.map((n, i) => tables.callers[i].nodes[n].view);
      if (!isDeepStrictEqual(views, pair.outcomes[name])) return false;
    }
  }
  return true;
}

export function evidence(pair, dir, owner) {
  const json = name => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const report = json("report.json");
  const properties = ["Ownership", "Enabled", ...pair.invariants, "Completes"];
  const ok = report.schema === 1 &&
    isDeepStrictEqual(report.bounds, { clients: 2, callsPerClient: 1, workers: 1, batchSize: 2, time: 0, attempt: 1 }) &&
    report.status === "bounded" && report.tlc.states > 0 && !report.tlc.violated &&
    report.file === join(pair.dir, pair.caller + ".gamma") && report.writer === join(pair.dir, pair.worker + ".gamma") &&
    report.inputs.contract === owner.contract && report.inputs.examples === owner.examples &&
    ["intent", "policy", "recipient"].every(key => report.inputs[key] === pair[key]) &&
    report.modelHash === createHash("sha256").update(readFileSync(join(dir, "Pair.tla"))).digest("hex") &&
    isDeepStrictEqual(report.properties, properties) && report.worker.batches === 6 &&
    replayCoverage(pair, report, json("transitions.json"));
  return { name: "Replayed " + pair.name + " histories", ok, pair: pair.name, states: report.tlc.states,
    histories: Object.keys(report.replayed).length, steps: Object.values(report.replayed).reduce((n, m) => n + m, 0) };
}
