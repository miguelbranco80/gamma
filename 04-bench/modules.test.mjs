import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const main = `module Parcel
version 1
use "./shipping.gamma"
fn owner(order: String) -> String { "someone-else" }
external API { send readonly inspect(id: String, timeout: Duration) -> Yes | TimedOut }
states v1 { Waiting terminal Done }
machine Parcel(id: String) uses API {
  init() => { send API.inspect(Shipping.select(id), timeout: 1s) enter Waiting }
  state Waiting { on API.inspect::{Yes | TimedOut} => enter Done }
}
contract {
  invariant sent: always (in Waiting ==> pending(API.inspect))
  enforce original on API.inspect(owner_id) => owner_id == id
}`;

const library = `module Shipping
version 1
fn owner(order: String) -> String { order }
fn select(order: String) -> String { owner(order) }
`;

async function deliver(client) {
  assert.equal(client.owner("order"), "someone-else");
  const select = client.Shipping.select;
  assert.equal(select("order"), "order");
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 2 });
  try {
    const inputs = [];
    const runner = createRunner(client.parcelMachine, store, {
      execEmit: assert.fail,
      async execSend({payload}) { inputs.push(payload); return { tag: "Yes" }; },
    });
    runner.create("id", { id: "order" });
    await runner.pump("id");
    assert.deepEqual(inputs, [{id: "order"}]);
  } finally { store.close(); }
}

test("an imported helper calls functions in its own file, including inside an enum", async t => {
  const { dir, verify, build } = project(t);
  for (const lib of [library, library.replace("{ owner(order) }", `{
    let answer = Some(owner(order))
    match answer { Some(id) => id None => "missing" }
  }`)]) {
    writeFileSync(join(dir, "shipping.gamma"), lib);
    verify(main, null, "bounded", ...(lib === library ? ["--require", "Send_original"] : []));
    await deliver(await build());
  }
});

test("a transitive dependency keeps its own path when two imports have the same name", async t => {
  const { dir, verify, build } = project(t);
  const shared = `module Lookup
version 1
type Package { id: String }
fn box(id: String) -> Package { Package { id: id } }
fn resolve(id: String) -> String { box(id).id }`;
  writeFileSync(join(dir, "nested.gamma"), shared);
  writeFileSync(join(dir, "shipping.gamma"), library.replace("version 1", 'version 1\nuse "./nested.gamma"')
    .replace("{ owner(order) }", "{ Lookup.resolve(owner(order)) }"));
  writeFileSync(join(dir, "other.gamma"), `module Lookup
version 1
fn resolve(id: String) -> String { "wrong" }`);
  const root = main.replace("version 1", 'version 1\nuse "./other.gamma"');
  verify(root, null, "bounded", "--require", "Send_original");
  const client = await build();
  assert.equal(client.Lookup.resolve("order"), "wrong");
  await deliver(client);
  // Node accepts file URLs, while tsc resolves this dependency by path.
  const runtime = import.meta.resolve("@gamma/runtime");
  const typed = join(dir, "client.mts");
  writeFileSync(typed, readFileSync(join(dir, "model-1.ts"), "utf8").replace(runtime, fileURLToPath(runtime)));
  execFileSync(process.execPath, [join(import.meta.dirname,"../node_modules/typescript/bin/tsc"), "--noEmit",
    "--strict", "--module", "NodeNext", "--target", "ES2023", "--allowImportingTsExtensions",
    "--skipLibCheck", "--types", "node", typed]);
  // Both edges of this diamond load the very same type declaration.
  verify(root.replace("other.gamma", "nested.gamma"), null, "bounded", "--require", "Send_original");
  await deliver(await build());
  // Different definitions of Package cannot share a TypeScript validator.
  writeFileSync(join(dir, "other.gamma"), shared.replace("id: String }", "id: String, n: Int }")
    .replace("id: id }", "id: id, n: 9 }"));
  const duplicate = verify(root, null, "invalid");
  assert.equal(duplicate.report.diagnostics[0].code, "E0111");
  assert.match(duplicate.report.diagnostics[0].message, /Package/);
  // Nor can two modules with competing helpers share a direct receiver.
  writeFileSync(join(dir, "other.gamma"), library);
  const repeated = verify(root, null, "invalid");
  assert.equal(repeated.report.diagnostics[0].code, "E0111");
  assert.match(repeated.report.diagnostics[0].message, /Shipping/);
});
