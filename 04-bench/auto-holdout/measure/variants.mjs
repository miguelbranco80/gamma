import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./app.gamma", import.meta.url), "utf8");

function edit(id, group, expected, before, after) {
  assert.equal(source.split(before).length, 2, `Expected one edit site for ${id}`);
  return { id, group, expected, source: source.replace(before, after) };
}

export const variants = [
  { id: "original", source, group: "control", expected: null },
  edit("ceil-from-below", "control", null,
    "(pages + 1) / 2", "(pages - 1) / 2 + 1"),
  edit("pool-copies", "fault", "odd-booklets",
    "((pages + 1) / 2) * copies", "(pages * copies + 1) / 2"),
  edit("extra-ream", "fault", "full-ream",
    "(sheets + 499) / 500", "(sheets + 500) / 500"),
  edit("require-spare", "fault", "exact-stock",
    "stock < needed", "stock <= needed"),
  edit("any-press", "fault", "other-press",
    "report.job != job || report.press != press", "report.job != job"),
  edit("missing-is-empty", "fault", "unknown-then-known",
    "None => { stay Waiting(deadline) }", "None => { enter Short }"),
  edit("accept-at-cutoff", "fault", "report-first",
    "now >= deadline", "now > deadline"),
  edit("restart-alarm", "fault", "unknown-then-alarm",
    "None => { stay Waiting(deadline) }", "None => { enter Waiting(deadline) }"),
  edit("allow-restock", "change", "one-sheet-over",
    "stock < needed { enter Short }", "stock < needed { stay Waiting(deadline) }"),
];
