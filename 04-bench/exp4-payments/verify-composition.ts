import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compile, replaceOnce, type Edit } from "./compile.ts";
import { sample } from "./samples.ts";
import { observe, render } from "./observe.ts";

const app = import.meta.dirname;
const text = (path: string) => readFileSync(join(app, path), "utf8");
const jar = resolve(process.env.TLC_JAR ?? join(app, "../../tools/tla2tools.jar"));
const { values } = parseArgs({ options: { out: { type: "string" }, only: { type: "string" } } });
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "gamma-composition-"));
if (values.out) mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), "gamma-samples-"));
type Compiled = "payout" | "payout-v2" | "writer";
interface Control {
  name: string;
  expected: string;
  target?: Compiled | "model";
  edit?: Edit;
  trace?: "A" | "B";
  reverse?: boolean;
}

const controls: Control[] = [
  { name: "reference", expected: "bounded" },
  { name: "replay-A", expected: "replayed", trace: "A" },
  { name: "replay-B", expected: "replayed", trace: "B" },
  { name: "reverse-queue", expected: "rejected-at-flush", trace: "A", reverse: true },
  { name: "preserve-amount", expected: "bounded", target: "payout",
    edit: ["net: gross - charge", "net: gross - charge + 0"] },
  { name: "forget-head", expected: "Ownership", target: "writer",
    edit: ["head: next, tail: None", "head: s.head, tail: None"] },
  { name: "wrong-net", expected: "Arguments", target: "payout",
    edit: ["net: gross - charge", "net: gross - charge + 1"] },
  { name: "skip-posting", expected: "Reply", target: "writer",
    edit: [" && item.posting == receipt.posting", ""] },
  { name: "expose-posted", expected: "Views", target: "payout-v2",
    edit: ['| Recording => Legacy { status: "Pending", receipt: None }',
      '=> Legacy { status: "Pending", receipt: None }\n  Recording => Legacy { status: "Posted", receipt: None }'] },
  { name: "wrong-wait", expected: "UpgradePreserves", target: "payout-v2",
    edit: ["Posting(s) => Posting {", "Posting(s) => Looking {"] },
  // Keep the successful decision in the table but remove it from the real relation.
  { name: "absent-ack", expected: "Admits", target: "model",
    edit: ['r.event # "Ledger.record::Recorded"', 'r.event # "Ledger.record::Recorded" /\\ r.event # "Bank.post::Posted"'] },
  { name: "no-verifier", expected: "Reply", target: "model",
    edit: ["r.answer # 0 /\\ r.answer # i", "FALSE"] },
  { name: "no-progress-assumption", expected: "Completes", target: "model",
    edit: [" /\\ WF_vars(Advance)", ""] },
];
const selected = controls.filter(c => !values.only || c.name === values.only);

function diagnose(log: string, status: number | null) {
  if (status === 0 && log.includes("Model checking completed. No error has been found.")) return "bounded";
  if (status !== null && status !== 0) {
    const invariant = /Error: Invariant (\w+) is violated/.exec(log);
    if (invariant) return invariant[1]!;
    // The configuration contains exactly one temporal property.
    if (/Error: Temporal (?:properties were|property Completes was) violated\./.test(log) &&
        text("Payments.cfg").match(/^PROPERTY .+$/gm)?.join() === "PROPERTY Completes") return "Completes";
  }
  return "unverified";
}

async function check(c: Control) {
  const dir = join(out, c.name), work = join(scratch, c.name);
  mkdirSync(dir);
  const replay = "npm --workspace gamma-exp4-payments run verify:composition -- --only " + c.name;
  const evidence = { control: c.name, expected: c.expected, replay, target: c.target, edit: c.edit };
  try {
    const build = (name: Compiled) => name === c.target ? c.edit : undefined;
    const a = await compile(work, "payout", build("payout"));
    const b = await compile(work, "payout-v2", build("payout-v2"));
    const w = await compile(work, "writer", build("writer"));
    for (const file of ["payout.gamma", "payout-v2.gamma", "protocol.gamma", "writer.gamma"]) {
      copyFileSync(join(work, file), join(dir, file));
    }
    const rows = sample(a, b, w);
    const line = text("payout-v2.gamma").split("\n").findIndex(l => /^migrate v1 -> v2/.test(l)) + 1;
    if (!line) throw new Error("Missing version 2 migration");
    const base = text("composition.tla.in").replace("@MIGRATION_LINE@", String(line)).replace("@SAMPLES@", () => rows)
      .replace("@POLICY@", () => text("policy.tla.in"));
    const model = c.target === "model" ? replaceOnce(base, c.edit!) : base;
    writeFileSync(join(dir, "Payments.tla"), model);
    copyFileSync(join(app, "Payments.cfg"), join(dir, "Payments.cfg"));
    let module = "Payments", count = 0;
    if (c.trace) {
      module = "Replay";
      const commits = await observe(work, c.trace, !!c.reverse, a, b, w);
      count = commits.length;
      writeFileSync(join(dir, "commits.json"), JSON.stringify(commits, null, 2) + "\n");
      writeFileSync(join(dir, "Replay.tla"), text("Replay.tla.in").replace("@HISTORY@", () => render(commits)));
      writeFileSync(join(dir, "Replay.cfg"), "SPECIFICATION Run\nCHECK_DEADLOCK TRUE\n" +
        text("Payments.cfg").split("\n").filter(s => s.startsWith("INVARIANT ")).join("\n") + "\n");
    }
    const result = spawnSync("java", [
      "-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC", "-workers", "1", "-fp", "0",
      "-seed", "1", "-cleanup", "-config", module + ".cfg", module + ".tla",
    ], { cwd: dir, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    const log = (result.stdout ?? "") + (result.stderr ?? "");
    writeFileSync(join(dir, "tlc.log"), log);
    if (result.error) throw result.error;
    let actual = diagnose(log, result.status);
    const states = Number(/(\d+) distinct states found/.exec(log)?.[1] ?? 0);
    const trace = [...log.matchAll(/last = <<([\s\S]*?)>>/g)].map(m => m[1]!.replace(/\s+/g, " "));
    if (c.trace) {
      if (actual === "bounded" && states === count + 1) actual = "replayed";
      else if (result.status !== 0 && log.includes("Error: Deadlock reached.") &&
          states === 8 && /k = 7\b/.test(log) && trace.at(-1)?.includes("Bank.lookup::Found")) {
        actual = "rejected-at-flush";
      } else actual = "unverified";
    }
    const ok = actual === c.expected && states > 0 &&
      (actual === "bounded" || actual === "replayed" || trace.length > 0);
    if (!ok) console.error(log.slice(-3000), "\nReplay with", replay);
    return { ...evidence, ok, actual, states, trace, commits: count || undefined };
  } catch (error) {
    console.error(c.name, error, "\nReplay with", replay);
    return { ...evidence, ok: false, actual: "unverified", error: String(error), states: 0, trace: [] };
  }
}

try {
  if (!selected.length) throw new Error("Unknown control " + values.only);
  const results = [];
  for (const c of selected) {
    const row = await check(c);
    results.push(row);
    console.log(row.ok ? "PASS" : "FAIL", c.name, row.actual, row.states, "distinct states");
    if (row.trace.length) console.log("  " + row.trace.at(-1));
  }
  const ok = results.every(r => r.ok);
  writeFileSync(join(out, "report.json"), JSON.stringify({
    ok, results, properties: text("Payments.cfg").trim().split("\n"),
    bounds: "Two scoped orders, CHF 10001 cents, one Writer with a two-item batch, one optional upgrade.",
    assumptions: [
      "Atomic local commits and ordered reply routing. Clock, attempt generations and process failure windows are abstract.",
      "Authoritative external evidence. The verifier vetoes a reply whose evidence does not match its original entry.",
      "Weak fairness of Advance requires eventual progress, including successful lookup and receipt delivery.",
    ],
  }, null, 2) + "\n");
  console.log("Results in", out);
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
