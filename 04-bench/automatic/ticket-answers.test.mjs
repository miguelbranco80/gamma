// A question about one build. Both the model and the executable are
// regenerated from the same source each time, including wrong-source edits.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { printTicketQuestions, ticketAnswers, ticketRecovery } from "../../compiler/bin/model/ticket-answers.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payment = name => stripped("04-bench/exp4-payments/" + name + ".gamma");

async function build(t, source, peer = false) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-tickets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), out = join(dir, "archive");
  writeFileSync(file, source);
  if (peer) for (const f of ["protocol", "writer"]) writeFileSync(join(dir, f + ".gamma"), payment(f));
  const run = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const runs = await crosscheck(gamma, file, out);
  assert.equal(runs.status, "sampled", runs.error);
  assert.equal(runs.ticketAnswers?.status, "sampled", runs.ticketAnswers?.error);
  return { runs, tickets: runs.ticketAnswers, file, dir };
}

test("an intermediate Posted answer is intentional, a terminal ID difference deserves a question", async t => {
  const payout = payment("payout");
  const clean = (await build(t, payout, true)).tickets;
  assert.ok(clean.terminals > 0);
  assert.deepEqual(clean.fields.map(f => f.field), ["receipt", "status"]);
  assert.deepEqual(clean.questions, []);
  const { runs, tickets, dir, file } = await build(t, payout.replace("Some(r.posting)", "Some(r.entry)"), true);
  assert.equal(tickets.questions.length, 1);
  const [q] = tickets.questions;
  assert.ok(q.replayed);
  assert.equal(q.field, "receipt");
  const reply = q.trace.at(-1).event;
  assert.equal(reply.kind, "Ledger.record::Recorded");
  assert.deepEqual(q.before, { tag: "Some", value: reply.payload.entry });
  assert.deepEqual(q.after, { tag: "Some", value: reply.payload.posting });
  assert.notDeepEqual(q.before, q.after);

  // Check the two actual views of one transaction on a restarted database.
  const rr = invoke(dir, gamma, ["review", file, "--recover", "--out", "audit"]);
  assert.equal(rr.status, 0, rr.stderr + rr.stdout);
  assert.match(rr.stdout, /SQLite recovery case .*v1\.receipt.*v2\.receipt.*intentional/);
  const review = JSON.parse(readFileSync(join(dir, "audit", "report.json")));
  assert.equal(review.status, "analyzed");
  const { recovery, ticketRecovery: recovered } = review.evidence;
  assert.equal(recovered.status, "sampled", recovered.error);
  assert.equal(recovered.role, "task");
  assert.equal(recovered.questions.length, 1);
  const [s] = recovered.questions;
  const o = recovery.cases[s.caseIndex].recovery.outcomes[s.outcomeIndex];
  assert.equal(o.reason, "terminal");
  assert.deepEqual([o.views.v1.status, o.views.v2.status], ["Paid", "Paid"]);
  assert.equal(s.before.value, o.state.value.value.entry);
  assert.equal(s.after.value, o.state.value.value.posting);
  assert.notDeepEqual(s.before, s.after);
  recovery.local.writer.compiled = "a".repeat(64);
  assert.equal(ticketRecovery(runs, recovery).status, "unverified");

  // Consistently wrong versions can agree. No owner specified which ID
  // a receipt promises, so this automatic comparison cannot choose either.
  const both = await build(t, payout.replaceAll("Some(r.posting)", "Some(r.entry)"), true);
  assert.deepEqual(both.tickets.questions, []);

  // A previous release supplies the missing reference, even when the
  // current pair of versions agrees. Neither file carries a contract.
  writeFileSync(join(both.dir, "previous.gamma"), payout);
  const diff = invoke(both.dir, gamma, ["review", "previous.gamma", both.file, "--out", "delta"]);
  assert.match(diff.stdout, /views\.v1\.receipt\.value .* → /);
  assert.equal(JSON.parse(readFileSync(join(both.dir, "delta", "report.json"))).status, "changed");

});

const intro = stripped("04-bench/exp2-payout/intro/payout.gamma") + `
type Status { final_answer: String }
view v10 -> Status {
  Paying | Checking => Status { final_answer: "Pending" }
  Paid | NeedsReview => Status { final_answer: "Closed" }
}
view v2 -> Status {
  Paying | Checking => Status { final_answer: "Pending" }
  Paid | NeedsReview => Status { final_answer: "Finished" }
}`;

test("intentional renaming stays advisory. A rule blocking every example suppresses the question", async t => {
  const { runs, tickets } = await build(t, intro);
  const [q] = tickets.questions;
  assert.deepEqual([q.older, q.newer, q.field, q.before, q.after], ["v2", "v10", "final_answer", "Finished", "Closed"]);
  printTicketQuestions(runs, undefined, (...args) => assert.match(args.join(" "), /simulated completion/));
  const blocked = await build(t, intro + "\ncontract { enforce amount on Bank.pay(dest, n) => n != cents }\n");
  assert.equal(blocked.tickets.candidates, 1);
  assert.ok(blocked.tickets.tried > 0);
  assert.deepEqual(blocked.tickets.questions, []);
});

test("scalar constructor tags are not record fields, and no final sample is reported as such", async () => {
  assert.equal(ticketAnswers(["v1", "v1.tag", "v2", "v2.tag"]), undefined);
  assert.equal(ticketAnswers(["v1.x", "v1.x.tag", "v2.y", "v2.y.tag"]), undefined);
  const unused = ticketAnswers(["v1.tag", "v2.tag"]);
  assert.equal((await unused.replay()).status, "unreached");
});
