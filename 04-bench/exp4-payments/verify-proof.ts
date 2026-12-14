// The theorem and its counterexamples use the *same* source the CLI compiles.
// SQLite and recipient checks are separate, including a correct helper used incorrectly.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { ArithmeticError, InstanceNotFoundError } from "@gamma/runtime";
import { compile, type Edit } from "./compile.ts";
import { Recipients } from "./providers.ts";
import { sample } from "./samples.ts";

const app = import.meta.dirname;
const gamma = join(app, "../../compiler/bin/gamma");
const local = join(app, "../../tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out ? resolve(values.out) : mkdtempSync(join(tmpdir(), "gamma-proof-"));
if (values.out) mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), "gamma-execution-"));
const text = (file: string) => readFileSync(file, "utf8");
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const rule = text(join(app, "proof/Rule.lean.in"));
const amounts = [1, 2, 98, 99, 100, 101, 199, 200, 9999, 10000, 10001, 19999, 20000, 20001, 999999999999, 1000000000000];
const replay = "npm --workspace gamma-exp4-payments run verify:proof";
const results: object[] = [];
const allowed = ["propext", "Classical.choice", "Quot.sound"];

function run(program: string, args: string[], cwd: string) {
  const r = spawnSync(program, args, { cwd, encoding: "utf8", timeout: 30000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error([program, ...args, r.stderr, r.stdout].join("\n"));
  return r.stdout.trim();
}

// Independently restate each required type. Lean rejects a weaker statement
// even if it has the right name and an allowed transitive axiom set.
const required = {
  wrong_argument: '(compute "order" "Ann" "CHF" 20000).f_gross = 20001 ∧ ¬ correctPayment "order" "Ann" "CHF" 20000',
  payment_preserved: "∀ (id payee currency : String) (n : Int), 1 ≤ n → n ≤ 1000000000000 → correctPayment id payee currency n",
  off_sample: 'correctPayment "order" "Ann" "CHF" 10001 ∧ ¬ correctPayment "order" "Ann" "CHF" 20000',
  unsafe_intermediate: '(compute "order" "Ann" "CHF" 1000000000000).f_net = 990000000000 ∧ ¬ safe "order" "Ann" "CHF" 1000000000000',
};

function proof(work: string, dir: string, source: string, template: string, theorem: keyof typeof required, argument?: string) {
  const args = argument ? ["--argument", argument] : ["payment"];
  const body = run(gamma, ["lean", source, ...args], work);
  const edges: { from: number; send: number }[] = [];
  if (argument) {
    const header = body.split("\n", 1)[0]!;
    assert.ok(header.startsWith("-- Argument " + argument + " at "));
    for (const m of header.matchAll(/L(\d+)->L(\d+)/g)) edges.push({ from: Number(m[1]), send: Number(m[2]) });
    assert.ok(edges.length, "Missing argument sites for " + argument);
  }
  const goal = text(join(app, "proof", template + ".lean.in"));
  const signature = "example : " + required[theorem] + " := " + theorem + "\n";
  const file = body + "\n\n" + rule + "\n" + goal + "\n" + signature;
  writeFileSync(join(dir, "Payment.lean"), file);
  assert.doesNotMatch(file, /\b(sorry|admit|axiom|native_decide)\b/);
  let log: string;
  try {
    log = run(lean, ["-DwarningAsError=true", "Payment.lean"], dir);
  } catch (error) {
    writeFileSync(join(dir, "failure.txt"), String(error) + "\n");
    const line = edges[0]?.send ?? Number(/Gamma line (\d+)/.exec(body)?.[1] ?? 1);
    const at = source + ":" + line;
    console.error(at, "Proof failed for", argument ?? "payment", "replay with", replay);
    if (process.env.GITHUB_ACTIONS === "true") {
      console.log("::error file=04-bench/exp4-payments/" + source + ",line=" + line +
        "::Lean failed for " + (argument ?? "payment") + ". Replay with " + replay);
    }
    throw error;
  }
  writeFileSync(join(dir, "audit.txt"), log + "\n");
  const match = /^'(\w+)' depends on axioms: \[([^\]]+)\]$/.exec(log);
  assert.equal(match?.[1], theorem, "Missing theorem audit for " + theorem);
  const axioms = match![2]!.split(", ");
  for (const axiom of axioms) assert.ok(allowed.includes(axiom), "Unexpected axiom " + axiom);
  return { theorem, argument, edges, axioms, projection: hash(body), sourceHash: hash(text(join(work, source))),
    proofHash: hash(file) };
}

type Payout = typeof import("./generated/payout.ts") | typeof import("./generated/payout-v2.ts");
type Writer = typeof import("./generated/writer.ts");

// Never derive expected fields with the helper being proved.
async function observe(program: Payout, writer: Writer, work: string, wrongCall: boolean, guarded = false) {
  const bank = new Recipients(":memory:");
  const db = join(work, "payments.sqlite");
  const service = program.openPayout({ db, externals: bank.externals, writer: writer.writerProgram, verify: bank.verify });
  const inspect = new DatabaseSync(db, { readOnly: true });
  const seen: object[] = [];
  try {
    for (const gross of wrongCall ? [20000] : amounts) {
      const id = String(gross), operation = JSON.stringify(["test", id]);
      const payee = "Ann", currency = "CHF", fee = Number(BigInt(gross) / 100n);
      const expected = { operation, payee, currency, gross, fee, net: gross - fee };
      assert.deepEqual(program.payment(operation, payee, currency, gross), expected);
      bank.expect(operation, payee, gross);
      const ticket = service.for("test").submit(id, { payee, currency, gross });
      if (guarded) {
        await assert.rejects(service.step(), /Contract post_order failed on Bank.post/);
        assert.equal(inspect.prepare("SELECT 1 FROM outbox WHERE kind = 'Bank.post'").get(), undefined);
        assert.equal(ticket.status("v2").status, "Pending");
        assert.equal(bank.calls("post").length, 0);
        seen.push({ gross, expected, rejectedBeforeQueue: true });
        continue;
      }
      await service.step();
      const saved = inspect.prepare(`SELECT payload_json FROM outbox WHERE instance_id = ?
        AND status = 'Pending' AND kind = 'Bank.post'`).get(operation);
      const order = JSON.parse(String(saved?.payload_json)).order;
      seen.push({ gross, expected, queued: order });
      if (wrongCall) {
        assert.deepEqual(order, { ...expected, gross: gross + 1, net: gross + 1 - fee });
        await assert.rejects(service.step(), { name: "EvidenceError", phase: "request" });
        assert.equal(bank.calls("post").length, 0);
        assert.equal(ticket.status("v2").status, "Pending");
      } else {
        assert.deepEqual(order, expected);
        await service.step();
        assert.deepEqual(bank.calls("post").at(-1), { order: expected, permit: "permit/" + operation });
        assert.equal(service.flush(), true);
        await service.step();
        await service.step();
        assert.equal(ticket.status("v2").status, "Paid");
      }
    }
    assert.equal(bank.calls("post").length, wrongCall ? 0 : amounts.length);
    return seen;
  } finally { await service.close(); inspect.close(); bank.close(); }
}

interface Case {
  name: string;
  module: "payout" | "payout-v2";
  edit?: Edit;
  witness?: "OffSample" | "Overflow";
}

const cases: Case[] = [
  { name: "original", module: "payout" },
  { name: "upgrade", module: "payout-v2" },
  { name: "plus-zero", module: "payout-v2", edit: ["net: gross - charge", "net: gross - charge + 0"] },
  { name: "off-sample", module: "payout-v2", witness: "OffSample",
    edit: ["gross / 100 }", "gross / 100 + gross / 20000 }"] },
  { name: "overflow", module: "payout-v2", witness: "Overflow",
    edit: ["net: gross - charge", "net: gross - charge + ((gross * 1000000 + 1) - gross * 1000000) - 1"] },
  { name: "wrong-call", module: "payout-v2",
    edit: ["gross), authorization, timeout: 5s", "gross + 1), authorization, timeout: 5s"] },
];

let version = "";
let ok = false;
try {
  try {
    version = run(lean, ["--version"], app);
  } catch (error) {
    throw new Error("Lean 4.22.0 is required. Set LEAN to the executable or put lean on PATH.", { cause: error });
  }
  assert.match(version, /^Lean \(version 4\.22\.0, .*commit ba2cbbf09d4978f416e0ebd1fceeebc2c4138c05,/);
  const writer = await compile(join(scratch, "writer"), "writer");
  const original = await compile(join(scratch, "base"), "payout");
  const upgrade = await compile(join(scratch, "base"), "payout-v2");
  const table = sample(original, upgrade, writer);
  let reference = "";
  for (const c of cases) {
    const work = join(scratch, c.name), dir = join(out, c.name);
    mkdirSync(dir);
    const program = await compile(work, c.module, c.edit);
    const source = c.module + ".gamma";
    for (const file of [source, "protocol.gamma"]) copyFileSync(join(work, file), join(dir, file));
    console.log("Checking", source, c.name);
    const audit = proof(work, dir, source, c.witness ?? "Preserve",
      c.witness === "OffSample" ? "off_sample" : c.witness === "Overflow" ? "unsafe_intermediate" : "payment_preserved");
    const argumentsChecked = [];
    if (c.name === "original" || c.name === "upgrade" || c.name === "wrong-call") {
      for (const argument of ["Approvals.check.order", "Bank.post.order", "Bank.lookup.order", "Ledger.record.item.payment"]) {
        const location = join(dir, argument);
        mkdirSync(location);
        const wrong = c.name === "wrong-call" && argument === "Bank.post.order";
        const result = proof(work, location, source, wrong ? "WrongCall" : "Preserve",
          wrong ? "wrong_argument" : "payment_preserved", argument);
        argumentsChecked.push(result);
        console.log("  ", argument, result.edges.length, "edges", result.theorem);
      }
    }
    let observation: object;
    if (c.witness === "OffSample") {
      assert.equal(c.module, "payout-v2");
      const changed = program as typeof upgrade;
      assert.equal(sample(original, changed, writer), table);
      assert.equal(program.fee(10001), 100);
      assert.equal(program.fee(20000), 201);
      observation = { identicalTable: hash(table), gross: 20000, expected: 200, actual: program.fee(20000) };
    } else if (c.witness === "Overflow") {
      const gross = 1000000000000;
      assert.equal(program.payment("order", "Ann", "CHF", 10001).net, 9901);
      assert.throws(() => program.payment("order", "Ann", "CHF", gross), ArithmeticError);
      const bank = new Recipients(":memory:");
      const service = program.openPayout({ db: ":memory:", externals: bank.externals,
        writer: writer.writerProgram, verify: bank.verify });
      try {
        const client = service.for("test");
        assert.throws(() => client.submit("unsafe", { gross, payee: "Ann", currency: "CHF" }),
          { name: "ArithmeticError", operator: "*" });
        assert.throws(() => client.resume("unsafe"), InstanceNotFoundError);
        assert.equal(await service.step(), 0);
        assert.deepEqual(bank.calls("approve"), []);
      } finally { await service.close(); bank.close(); }
      observation = { gross, mathematicalNet: 990000000000, rejectedBeforeAdmission: true };
    } else {
      if (c.name === "upgrade") reference = audit.projection;
      if (c.name === "wrong-call") assert.equal(audit.projection, reference);
      const wrong = c.name === "wrong-call";
      const orders = await observe(program, writer, work, wrong, wrong);
      writeFileSync(join(dir, "orders.json"), JSON.stringify(orders, null, 2) + "\n");
      if (wrong) {
        // Keep the older independent recipient control. Disable only the rule
        // that now prevents the changed argument from reaching the outbox.
        const second = join(work, "without-rule");
        const unguarded = await compile(second, c.module, c.edit, [
          "enforce post_order on Bank.post(sent, permit) => sent == payment(operation, payee, currency, gross)", "",
        ]);
        const queued = await observe(unguarded, writer, second, true);
        assert.equal(queued.length, 1);
        writeFileSync(join(dir, "without-rule.json"), JSON.stringify(queued, null, 2) + "\n");
      }
      observation = { orders: orders.length, rejectedBeforePost: wrong, rejectedBeforeQueue: wrong, adapterControl: wrong };
    }
    results.push({ ...c, ...audit, argumentsChecked, observation });
    console.log("PASS", c.name, audit.theorem, audit.axioms.join(", "));
  }
  ok = results.length === cases.length;
} finally {
  const report = { ok, version, replay, ruleHash: hash(rule), amounts, results };
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  rmSync(scratch, { recursive: true, force: true });
  console.log("Results in", out);
}
