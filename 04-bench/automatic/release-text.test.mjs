// Compare the inferred equation with an ordinary SQLite claim and the
// actual job immediately before "close s.job". No test emit or probe build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const full = process.env.GAMMA_RELEASE_TEXT_FULL === "1";

// The last two columns, when present, give the expected prefix and suffix
// before mutating the saved key. Other expressions exercise abstention.
const forms = {
  direct: ["key", "", ""],
  nested: ['let key = "inner:" + key let key = key + "/" "outer/" + key + ":end"', "outer/inner:", "/:end"],
  suffix: ['key + "/end"', "", "/end"],
  unicode: ['"λ☃/" + key + "/α"', "λ☃/", "/α"],
  escapes: ['"\\\"a\\\"\\n" + key + "🌁\\t"', '"a"\n', "🌁\t"],
  shadow: ['let other = key let key = other "[" + key + "]"', "[", "]"],
  branch: ['if choose { let key = "@" + key key } else { let key = "@" + key key }', "@", ""],
  alias: ['let nested = Label { key: key } let key = nested.key key + "!"', "", "!"],
  different: ['if choose { let key = "@" + key key } else { let key = "@" + other key }'],
  replace: ['let key = other "prefix/" + key'],
  duplicate: ["key + key"],
  variable: ['"start/" + key + other'],
  empty: ['key + ""'],
};
const set = "stay Pending { job: s.job, key: key, item: s.item }";
const keep = "stay Pending(s)";
const edits = {
  same: keep,
  positive: `if key == s.item.key { ${set} } else { ${keep} }`,
  negative: `if key != s.item.key { ${keep} } else { ${set} }`,
  inverted: `if key != s.item.key { ${set} } else { ${keep} }`,
  alias: `{ let key = key if key == s.key { ${set} } else { ${keep} } }`,
  shadow: `if key == s.key { let key = s.item.key ${set} } else { ${keep} }`,
  rebound: `if key == s.key { let key = other ${set} } else { ${keep} }`,
  nested: `if key == s.key { let key = if choose { let key = s.key key } else { let key = other key } ${set} } else { ${keep} }`,
  assign: set,
  stable: `{ let inner = Label { key: s.item.key } let key = inner.key ${set} }`,
};

function* variants() {
  if (!full) {
    yield* [
      ["direct", "positive", false], ["nested", "alias", true], ["escapes", "shadow", false],
      ["shadow", "negative", true], ["branch", "stable", false], ["nested", "rebound", false],
      ["suffix", "nested", true], ["different", "same", false], ["replace", "positive", true],
      ["duplicate", "same", true],
    ];
    return;
  }
  for (const form of Object.keys(forms)) for (const edit of Object.keys(edits)) {
    for (const reverse of [false, true]) yield [form, edit, reverse];
  }
}

function source(body, edit, reverse) {
  const encode = "encode(key, other, choose)";
  const handle = reverse ? "key" : encode, subject = reverse ? encode : "key";
  const retry = `{
      let key = s.key
      let key = if choose { let key = key key } else { let key = key key }
      send Pool.remove(${subject}, timeout: 1s)
      stay Pending(s)
    }`;
  return `module Repeat
version 1
type Label { key: String }
linear type Job { label: String }
fn encode(key: String, other: String, choose: Bool) -> String { ${body} }
external Pool {
  send readonly remove(subject: String, timeout: Duration) -> Removed closes Job | TimedOut
}
event { Overwrite(String), Renew(String) }
states v1 { Pending { job: Job, key: String, item: Label } terminal Done }
machine Repeat(key: String, other: String, choose: Bool) uses Pool {
  init() => {
    let key = key
    let item = Label { key: key }
    let job = Job { label: ${handle} }
    send Pool.remove(${subject}, timeout: 1s)
    enter Pending { job: job, key: key, item: item }
  }
  state Pending(s) {
    on Overwrite(key) => ${edits[edit]}
    on Renew(key) => ${retry}
    on Pool.remove::TimedOut => ${retry}
    on Pool.remove::Removed => { close s.job enter Done }
  }
}`;
}

function observe(machine, args, replacement, timeout) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  try {
    store.createInstance(machine, "x", args);
    const step = event => {
      const result = store.dispatchEvent(machine, "x", event);
      assert.ok(result.accepted && !result.duplicate);
      return result;
    };
    const claim = () => store.claimPendingOutbox("x", 0, machine.protocol.command)[0];
    let cmd = claim();
    const answer = tag => step({ kind: cmd.kind + "::" + tag, attemptId: cmd.attemptId, claimGen: cmd.claimGen });
    if (replacement !== undefined) {
      step({ kind: "Overwrite", payload: replacement });
      if (timeout) answer("TimedOut");
      else step({ kind: "Renew", payload: args.other });
      cmd = claim();
    }
    const handle = store.getState("x").state.value.job.label;
    assert.equal(answer("Removed").state.tag, "Done");
    return [cmd.payload.subject, handle];
  } finally { store.close(); }
}

test("a name rebound under a guard or inside a text helper can refer to a different value", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-release-text-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "repeat.gamma");
  const inputs = [["a", "b"], ["a", "a"], ["", "x"], ["⊥/α", "β"], ["/end", "\\n"], ["🧪\u0000", "x"]];
  const counts = { programs: 0, direct: 0, derived: 0, checked: 0, broken: 0, other: 0 };
  for (const [form, edit, reverse] of variants()) {
    const [body, prefix, suffix] = forms[form];
    writeFileSync(file, source(body, edit, reverse));
    const report = JSON.parse(invoke(dir, gamma, ["verify", file, "--automatic", "--json"]).stdout);
    assert.ok(report.diagnostics.some(d => d.code === "E0804"), JSON.stringify(report.diagnostics));
    const [r] = report.requestSources.releases;
    const detail = JSON.stringify({ form, edit, reverse, r });
    counts.programs++;
    if (prefix === undefined) {
      assert.deepEqual([r.links, r.derived], [[], []], detail);
      counts.other++;
      continue;
    }
    const machine = (await compile(gamma, file)).bindings.repeatMachine;
    let differs = false, samples = 0;
    for (const [key, other] of inputs) for (const choose of [false, true]) {
      for (const [value, timeout] of [[undefined], [key, true], [key, false], [other, true], [other, false]]) {
        const [request, handle] = observe(machine, { key, other, choose }, value, timeout);
        const [outer, inner] = reverse ? [request, handle] : [handle, request];
        if (outer !== prefix + inner + suffix) differs = true;
        samples++;
      }
    }
    if (differs) {
      assert.deepEqual([r.links, r.derived], [[], []], detail);
      counts.broken++;
    } else {
      const pair = { field: "label", argument: "subject" };
      const relation = { ...pair, wrapped: reverse ? "request" : "handle", prefix, suffix };
      assert.deepEqual(r.links, form === "direct" ? [{ ...pair, guarded: false }] : [], detail);
      assert.deepEqual(r.derived, form === "direct" ? [] : [relation], detail);
      counts.direct += r.links.length;
      counts.derived += r.derived.length;
      counts.checked += samples;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, full
    ? { programs: 260, direct: 12, derived: 84, checked: 5760, broken: 64, other: 100 }
    : { programs: 10, direct: 1, derived: 4, checked: 300, broken: 2, other: 3 });
});
