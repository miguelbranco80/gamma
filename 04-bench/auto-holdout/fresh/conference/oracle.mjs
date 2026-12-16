import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SqliteGammaStore } from "@gamma/runtime";

const author = "Ines";
const first = "Uma";
const second = "Jin";
const pending = "Under review";
const review = (reviewer, score, expert = true) => ["review", { reviewer, score, expert }];
const withdraw = by => ["withdraw", { by }];

// Rows and columns are the two scores, from 1 to 5, when at least one reader is an expert.
const allocation = ["DDDDD", "DDDDD", "DDDPP", "DDPPO", "DDPOO"];
const slot = { D: "Declined", P: "Poster", O: "Oral" };

function* schedules() {
  for (let a = 1; a <= 5; a++) {
    for (let b = 1; b <= 5; b++) {
      for (const [x, y] of [[false, false], [false, true], [true, false], [true, true]]) {
        const decision = x || y ? slot[allocation[a - 1][b - 1]] : "Declined";
        const allowed = x && y && a === 4 && b === 4 ? ["Poster", "Oral"] : [decision];
        yield {
          schedule: `pair-${a}${x ? "e" : "r"}-${b}${y ? "e" : "r"}`,
          steps: [
            [review(first, a, x), pending, "missing-report"],
            [review(second, b, y), allowed],
          ],
        };
      }
    }
  }

  for (const [schedule, event, reason] of [
    ["same-reader", review(first, 1), "one-person-decision"],
    ["author-second", review(author, 1), "author-report"],
    ["low-second", review(second, 0), "invalid-score"],
    ["high-second", review(second, 6), "invalid-score"],
    ["reader-withdraws", withdraw(first), "withdrawal-rights"],
  ]) {
    yield { schedule, restart: true, steps: [
      [review(first, 5), pending, "missing-report"],
      [event, pending, reason],
      [review(second, 5), "Oral", "report-replaced"],
      [withdraw(author), "Oral", "decision-reopened"],
    ] };
  }

  yield { schedule: "before-first", steps: [
    [review(author, 5), "Submitted", "author-report"],
    [review(first, 0), "Submitted", "invalid-score"],
    [review(first, 6), "Submitted", "invalid-score"],
    [withdraw(first), "Submitted", "withdrawal-rights"],
    [withdraw(author), "Withdrawn", "withdrawal-rights"],
    [review(first, 5), "Withdrawn", "decision-reopened"],
  ] };
  yield { schedule: "author-exits", restart: true, steps: [
    [review(first, 4), pending, "missing-report"],
    [withdraw(author), "Withdrawn", "withdrawal-rights"],
    [review(second, 5), "Withdrawn", "decision-reopened"],
  ] };
}

function selectionIssue(allowed, observed) {
  if (allowed.includes("Declined")) return "ineligible-selection";
  if (observed === "Declined") return "missed-selection";
  return "wrong-format";
}

export async function replay(mod, dir) {
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, "conference-"));
  const dbPath = join(tmp, "papers.sqlite");
  const results = [];
  let store, client, boot = 0;

  function open() {
    store = new SqliteGammaStore({ dbPath, bootId: `session-${++boot}` });
    client = mod.createSubmission({ db: store, externals: {} });
  }
  async function close() {
    try { await client?.close(); }
    finally { store?.close(); client = store = undefined; }
  }

  try {
    open();
    for (const { schedule, steps, restart } of schedules()) {
      client.create(schedule, { author });
      const view = () => mod.submissionViews.v1(client.get(schedule).state);
      const views = [view()];
      let issue = views[0] === "Submitted" ? null : "initial-status";
      for (const [i, [[method, data], expected, reason]] of steps.entries()) {
        client[method](schedule, data, { eventId: `${schedule}-${i}` });
        const actual = view();
        views.push(actual);
        const allowed = Array.isArray(expected) ? expected : [expected];
        if (!allowed.includes(actual)) issue ??= reason ?? selectionIssue(allowed, actual);
        if (restart && i === 0) {
          await close();
          open();
          if (view() !== actual) issue ??= "lost-on-restart";
        }
      }
      results.push({ schedule, issue, views });
    }
    return results;
  } finally {
    try { await close(); }
    finally { rmSync(tmp, { recursive: true, force: true }); }
  }
}
