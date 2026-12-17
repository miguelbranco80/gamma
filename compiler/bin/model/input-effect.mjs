// Local independence is a universal statement about the selected
// handler. Sensitivity requires two actual commits. Report neither
// result until the field has really varied with the rest held fixed.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {numeric} from "./induction-logic.mjs";
import {proveInputEffects} from "./input-effect-proof.mjs";
import {auditInputPair,inputPairs} from "./input-effect-replay.mjs";
import {hash} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=(row,{evidence,...rest})=>hash(JSON.stringify([row.state,row.event,row.line,row.claim,
  row.proof,row.examples,row.complete,row.targets,rest]));

export async function inputEffects(plan,p,verified,h,row,out) {
  if (row.status!=="proved" || !row.complete || row.examples.length!==row.targets ||
      row.state!==h.from || row.event!==h.event || row.line!==h.line || row.claim.boundary ||
      row.claim.timer || row.claim.taskStop || row.claim.cells.some(c=>c.unknown.length) ||
      !row.claim.cells.some(c=>c.terminal && (c.equations || c.values.some(({type,value:v})=>
        numeric(type) && (v.formula || v.flag || v.delta!==undefined))))) return;
  try {
    const result=proveInputEffects(plan,p,h);
    if (!result) return;
    const {script,proof,targets}=result;
    const pairs=await inputPairs(plan,p,verified,row,targets);
    if (!pairs.some(t=>t.changed)) return;
    if (out) {
      proof.file="input-effect-"+(plan.handlers.indexOf(h)+1)+".smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    const report={digest:plan.digest,proof,pairs,
      scope:"Vary one typed field at this decision, holding all other data and the clock fixed. Compare completion, terminal tag and all stored terminal fields. A different branch alone does not count.",
      assumptions:"Checked projection and Z3. SQLite pairs start from fresh stores. No claim that every typed pair is reachable, or about other decisions, rejected inputs or intent."};
    report.evidence=stamp(row,report);
    return report;
  } catch (e) {
    if (e instanceof RequestMismatch) throw e;
    if (e instanceof CoverageError) throw new RequestMismatch(e.message);
    // Unsupported calculations or an inconclusive search leave the
    // original event proof intact.
  }
}

export function checkedInputEffects(row,digest) {
  const report=row?.inputEffects;
  try {
    if (!digest || digest!==report?.digest || row.status!=="proved" || !report.proof?.digest ||
        report.evidence!==stamp(row,report)) return [];
    for (const pair of report.pairs) auditInputPair(row,pair);
    return report.pairs;
  } catch {return [];}
}

export function inputEffectLines(row,digest) {
  const pairs=checkedInputEffects(row,digest);
  if (!pairs.length) return [];
  const independent=pairs.filter(x=>!x.changed).map(x=>x.field);
  const changed=pairs.length-independent.length;
  const lines=[];
  if (independent.length) lines.push("Proved · Vary one listed field alone and keep the input valid. Completion and terminal data stay the same.",
    independent.join(", ")+".");
  lines.push("SQLite · Changing one field at a time affected completion or the terminal result for "+
    changed+" of "+pairs.length+" fields tested.");
  return lines;
}
