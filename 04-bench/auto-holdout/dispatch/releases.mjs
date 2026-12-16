// Open after recording predictions. The blind directory contains only Gamma programs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

if (process.argv.length !== 3) throw new Error("Usage: node releases.mjs NEW_DIRECTORY");
const target = resolve(process.argv[2]);
const original = readFileSync(join(import.meta.dirname, "dispatch.gamma"), "utf8");
const digest = text => createHash("sha256").update(text).digest("hex");
const edits = [];
function release(intent, reason, example, ...pairs) {
  let program = original;
  for (const [before, after] of pairs) {
    assert.equal(program.split(before).length, 2, "Expected one occurrence of " + before);
    program = program.replace(before, () => after);
  }
  edits.push({ sha256: digest(program), program, intent, reason, example });
}

const cheaper = "h.cents < p.cents || (h.cents == p.cents && h.ready < p.ready)";
const matches = "r.order == order && r.press == winner.press && r.ticket == winner.ticket";
const update = "stay Collecting(round with { budget: change.cents })";
const race = "on Press.book::{TimedOut | UncertainCrash} => { enter CheckWithPress(winner) }";
const reprice = "increase the budget between concurrent responses without resetting the clock";

release("refactor", "An order can be compared as one value or by both of its fields.", null,
  ["q.run == round.run", "q.run.artwork == round.run.artwork && q.run.copies == round.run.copies"]);
release("refactor", "Being before the earlier cutoff means being before both times.", null,
  ["at < cutoff(q)", "at < q.expires && at < q.ready"]);
release("refactor", "State the preference from Pier's side, including an exact tie.", null,
  [cheaper, "p.cents < h.cents || (p.cents == h.cents && p.ready <= h.ready)"],
  ["        hill\n      } else { pier }", "        pier\n      } else { hill }"]);
release("refactor", "A redundant cap change can keep its current frame.", null,
  [update, `if change.cents == round.budget { stay Collecting(round) }
      else { ${update} }`]);
release("refactor", "Build the expected receipt and compare its three fields as a record.", null,
  ["if " + matches, `let expected = Receipt { order: order, press: winner.press, ticket: winner.ticket }
      if r == expected`]);
release("refactor", "Separate uncertainty about a timeout from uncertainty after restart.", null,
  [race, `on Press.book::TimedOut => { enter CheckWithPress(winner) }
    on Press.book::UncertainCrash => { enter CheckWithPress(winner) }`]);

release("policy", "Choose the first available pickup, using price to break ties.",
  "lower price beats earlier pickup",
  [cheaper, "h.ready < p.ready || (h.ready == p.ready && h.cents < p.cents)"]);
release("policy", "Require two eligible quotes for a competitive award.",
  "a busy press leaves its sibling live",
  ["None => hill", "None => None"], ["None => pier", "None => None"]);
release("policy", "An editor may cut a budget but cannot raise it mid-round.", reprice,
  [update, `if change.cents < round.budget { ${update} }
      else { stay Collecting(round) }`]);
release("policy", "Close bidding two seconds earlier and move the alarm with it.",
  "Pier wins an exact tie",
  ["closes: at + 10s", "closes: at + 8s"], ["after 10s => Select", "after 8s => Select"]);
release("policy", "Change the public instruction for an uncertain reservation to an explicit call.",
  "no answer",
  ['CheckWithPress(q) => "Check "', 'CheckWithPress(q) => "Call "']);

release("mistake", "The Hill lane saves a quote in the other press's slot.",
  "a busy press leaves its sibling live",
  ["round with { hill: Some(q) }", "round with { pier: Some(q) }"]);
release("mistake", "A budget edit retires outstanding quotes and pushes the alarm back.", reprice,
  [update, "enter Collecting(round with { budget: change.cents })"]);
release("mistake", "A revision asks Hill for the previous print run.",
  "revision supersedes both reads and keeps the edited cap",
  ['Press.quote.hill("Hill", change.run', 'Press.quote.hill("Hill", round.run']);
release("mistake", "The quantity drops out of the comparison with the artwork order.",
  "quantity changed",
  ["q.run == round.run", "q.run.artwork == round.run.artwork"]);
release("mistake", "Rewriting the inclusive cap as a strict upper bound can overflow.",
  "maximum representable cap",
  ["q.cents <= round.budget", "q.cents < round.budget + 1"]);
release("mistake", "The dispatch deadline can extend beyond the promised pickup.",
  "handoff at pickup time skips the booking even when the quote has not expired",
  ["safe_until: cutoff(winner)", "safe_until: winner.expires"]);
release("mistake", "A press-local ticket is accepted for a different order.",
  "wrong order",
  [matches, "r.press == winner.press && r.ticket == winner.ticket"]);
release("mistake", "A printer can receive a second booking after an uncertain first write.",
  "no answer",
  [race, `on Press.book::{TimedOut | UncertainCrash} => {
      send Press.book(order, winner, timeout: 3s, safe_until: cutoff(winner))
      enter Booking(winner)
    }`]);
release("mistake", "A withdrawal can hide a booking already sent to the press.",
  "booking already submitted cannot be withdrawn or revised locally",
  ["ignore Withdraw", "on Withdraw => { enter Withdrawn }"]);
release("mistake", "Hill's reply at the exact closing time counts before a delayed timer.",
  "the quote window is exclusive even if the timer is waiting to run",
  ["now < round.closes { stay Collecting(round with { hill:", "now <= round.closes { stay Collecting(round with { hill:"]);
release("mistake", "The booking adapter receives the quote ticket in the order field.",
  "Pier wins an exact tie",
  ["send Press.book(order, winner,", "send Press.book(winner.ticket, winner,"]);

edits.sort((a, b) => a.sha256.localeCompare(b.sha256));
assert.equal(new Set([digest(original), ...edits.map(edit => edit.sha256)]).size, edits.length + 1);
const key = JSON.stringify({
  original: digest(original),
  candidates: edits.map(({ program, ...entry }) => entry),
}, null, 2) + "\n";
mkdirSync(target);
copyFileSync(join(import.meta.dirname, "requirements.md"), join(target, "requirements.md"));
const blind = join(target, "blind");
mkdirSync(blind);
writeFileSync(join(blind, "original.gamma"), original);
for (const { sha256, program } of edits) writeFileSync(join(blind, sha256 + ".gamma"), program);
writeFileSync(join(target, "answers.json"), key, { mode: 0o600 });
writeFileSync(join(target, "answers.sha256"), digest(key) + "  answers.json\n");
console.log(edits.length + " candidates. Key SHA-256 " + digest(key));
