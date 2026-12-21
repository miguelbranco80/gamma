import { readFileSync } from "node:fs";
import { judge } from "./oracle.mjs";

export { judge };

const source = readFileSync(new URL("./app.gamma", import.meta.url), "utf8");

function edit(kind, id, before, after) {
  if (source.split(before).length !== 2) throw new Error(`Expected one edit site for ${id}`);
  return { id, kind, source: source.replace(before, after) };
}

export const variants = [
  { id: "original", kind: "original", source },
  edit("fault", "previous-code-job",
    'stage(plan, "code", next.code)', 'stage(plan, "code", p.code)'),
  edit("fault", "shared-depth",
    "next.code.done == codeDepth", "next.code.done == assetDepth"),
  edit("fault", "repeat-assembly",
    "stay Packaging { progress: s.progress, retried: true }", "stay Packaging(s)"),
  edit("fault", "plan-only",
    "result.inputs == inputs(plan, s.progress)", "result.inputs.plan == plan"),
  edit("fault", "finish-after-cancel",
    "on Cancel => enter Cancelled(s.progress)", "on Cancel => stay Packaging(s)"),
  edit("safe", "reverse-comparison",
    "next.assets.done < assetDepth", "assetDepth > next.assets.done"),
  edit("safe", "name-first-job",
    'send Farm.extend.code(stage(plan, "code", start), timeout: 60s)',
    'let first = stage(plan, "code", start)\n    send Farm.extend.code(first, timeout: 60s)'),
];
