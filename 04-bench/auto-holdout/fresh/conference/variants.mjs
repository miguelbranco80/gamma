import { readFileSync } from "node:fs";

const original = readFileSync(new URL("./app.gamma", import.meta.url), "utf8");

function edit(id, group, expected, before, after) {
  const parts = original.split(before);
  if (parts.length !== 2) throw new Error(`${id} needs one edit location`);
  return { id, source: parts.join(after), group, expected };
}

export const variants = [
  { id: "original", source: original, group: "control", expected: null },
  edit("poster-first", "control", null,
    "if total >= 9 { enter Oral }\n          else { enter Poster }",
    "if total < 9 { enter Poster }\n          else { enter Oral }"),
  edit("neither-expert", "control", null,
    "!(first.expert || r.expert)", "(!r.expert && !first.expert)"),
  edit("expert-consensus", "change", null,
    "if total >= 9", "if total >= 9 || (first.score == 4 && r.score == 4 && first.expert && r.expert)"),

  edit("repeat-reader", "fault", "one-person-decision",
    "r.reviewer == first.reviewer || !eligible", "!eligible"),
  edit("wrong-exclusion", "fault", "author-report",
    "!eligible(author, r.reviewer, r.score)", "!eligible(first.reviewer, r.reviewer, r.score)"),
  edit("second-withdrawal", "fault", "withdrawal-rights",
    "if w.by == author { enter Withdrawn }\n      else { stay OneReport(first) }",
    "if w.by == first.reviewer { enter Withdrawn }\n      else { stay OneReport(first) }"),
  edit("six-point-scale", "fault", "invalid-score",
    "score <= 5", "score <= 6"),
  edit("overwrite-mark", "fault", "report-replaced",
    "stay OneReport(first)\n      } else {", "stay OneReport(first with { score: r.score })\n      } else {"),
  edit("first-floor-only", "fault", "ineligible-selection",
    "r.score < 3 || total < 7", "total < 7"),
  edit("expert-unanimity", "fault", "missed-selection",
    "!(first.expert || r.expert)", "!(first.expert && r.expert)"),
  edit("slot-label", "fault", "wrong-format",
    'Poster => "Poster"', 'Poster => "Oral"'),
];
