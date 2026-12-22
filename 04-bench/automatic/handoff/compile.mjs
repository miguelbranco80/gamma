import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { issueCutoffs } from "../../../compiler/bin/model/issue-cutoff.mjs";

const cli = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const source = readFileSync(join(import.meta.dirname,"ticket.gamma"), "utf8");
const retry = "      send BoxOffice.hold(seat, timeout: 3ms, safe_until: closes)";
assert.equal(source.split(retry).length, 2);
const guarded = test => source.replace(retry, "      if now " + test + " closes {\n  " + retry)
  .replace("      enter Requesting(closes)", "        enter Requesting(closes)\n      } else { enter Closed }");
const variants = {
  ticket: source,
  strict: guarded("<"),
  inclusive: guarded("<="),
  extra: source.replace("12ms", "13ms"),
  tiny: source.replace("12ms", "1ms"),
  single: source.replace("12ms", "4ms"),
  renewal: source.replace(retry, retry.replace("safe_until: closes", "safe_until: now + 12ms")),
  immediate: source.replace("enter Waiting(closes)", "send BoxOffice.hold(seat, timeout: 3ms, safe_until: closes) enter Requesting(closes)"),
  shorter: source.replace("after 4ms", "after 3ms"),
};

export async function build(dir) {
  const facts = {};
  for (const [name, src] of Object.entries(variants)) {
    const folder = join(dir, name);
    mkdirSync(folder);
    const file = join(folder, "ticket.gamma");
    writeFileSync(file, src);
    execFileSync(cli, ["check", file]);
    execFileSync(cli, ["build", file, join(folder, "ticket.ts"), "--local"]);
    const evidence = await issueCutoffs(cli, file, undefined, folder);
    assert.equal(evidence.status, "analyzed", JSON.stringify(evidence.error));
    const expected = { ticket:3,strict:3,inclusive:3,extra:4,tiny:1,single:1,shorter:4 };
    const op = "BoxOffice.hold";
    const window = evidence.windows.rows.find(r => r.operation === op);
    const elapsed = evidence.elapsed?.rows.find(r => r.operation === op);
    const spacing = evidence.eligible?.rows.find(r=>r.operation===op);
    assert.equal(spacing?.upperBound,expected[name],name);
    if (spacing) {
      assert.equal(evidence.program.digest,evidence.eligible.digest);
      assert.equal(spacing.windowProof,window.proof.digest);
      assert.equal(spacing.offsetMs,window.offsetMs);
    }
    // Validate the certificate against the independent spacing formula,
    // including the strict cutoff. Never trust the displayed total.
    function matches(result) {
      const w = result.windows.rows.find(r => r.operation === op);
      const q = result.eligible.rows.find(r => r.operation === op);
      return result.program.digest === result.eligible.digest &&
        result.program.digest === result.windows.digest &&
        w.status === "proved" && q.status === "proved" &&
        w.proof.expected.join(" ") === "sat unsat" &&
        w.proof.digest === q.windowProof && w.offsetMs === q.offsetMs &&
        q.upperBound === 1 + Math.floor((w.offsetMs - 1) / q.spacingMs);
    }
    if (spacing) assert.ok(matches(evidence));
    if (name==="ticket") {
      for (const damage of [
        e=>e.program.digest="changed",
        e=>e.eligible.rows[0].upperBound++,
        e=>e.eligible.rows[0].windowProof="stale",
        e=>e.windows.rows[0].proof.expected[1]="unknown",
        e=>e.windows.rows[0].offsetMs++,
      ]) {
        const copy=structuredClone(evidence);
        damage(copy);
        assert.equal(matches(copy),false);
      }
    }
    const fact = {
      eligible: spacing?.upperBound ?? null, window: window.status, firstOffset: window.offsetMs ?? null,
      spacing: spacing?.spacingMs ?? null, queueLimit: elapsed?.upperBound ?? null,
      laterQueueTimes: evidence.sends.filter(r => r.state !== null).map(r => r.relations[0].possible),
    };
    facts[name] = fact;
    assert.equal(fact.window, name === "renewal" ? "open" : "proved", name);
    assert.equal(fact.spacing, !spacing ? null : name === "shorter" ? 3 : 4, name);
    assert.equal(fact.queueLimit, name === "strict" ? 3 : name === "inclusive" ? 4 : null, name);
    const solver = execFileSync("z3", [join(folder,window.proof.file)], {encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(solver, name === "renewal" ? ["sat", "sat"] : ["sat", "unsat"]);
    writeFileSync(join(folder,"analysis.json"), JSON.stringify({fact, evidence}, null, 2));
  }
  return facts;
}
