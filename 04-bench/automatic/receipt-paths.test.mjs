import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { writeSeeds } from "../../compiler/bin/model/write-outcomes.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = `module Press
version 1
type Ticket { tone: String, edition: Nat }
type Mark { prior: Ticket, folio: String }
external Desk {
  send issue(item: Ticket, pages: Nat, timeout: Duration) -> Marked(Mark) | TimedOut | UncertainCrash
  send readonly trace(reference: Ticket, timeout: Duration) -> Located(Mark) | TimedOut
}
states v1 { Writing Checking terminal Filed(String) terminal Pending }
machine Press() uses Desk {
  init() => {
    send Desk.issue(Ticket { tone: "olive", edition: 3 }, 42, timeout: 2s)
    enter Writing
  }
  state Writing {
    on Desk.issue::Marked(m) => enter Filed(m.folio)
    on Desk.issue::{TimedOut | UncertainCrash} => {
      send Desk.trace(Ticket { tone: "olive", edition: 3 }, timeout: 1s)
      enter Checking
    }
  }
  state Checking {
    on Desk.trace::Located(m) => enter Filed(m.prior.tone)
    on Desk.trace::TimedOut => enter Pending
  }
}
view v1 -> String { Writing | Checking => "active" Filed(f) => f Pending => "pending" }
contract {
  enforce agrees on Desk.issue::Marked(item, n, mark) => mark.prior == item
  enforce matches on Desk.trace::Located(ref, mark) => mark.prior == ref
}
`;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-receipts-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return dir;
}

async function inspect(t,text = source,digest) {
  const file = join(scratch(t),"app.gamma");
  writeFileSync(file,text);
  const compiled = await compile(gamma,file);
  const seeds = { groups:new Map([["trial",[[{ init:{},atMs:37 }]]]]),gaps:new Set() };
  const report = await receiptPaths(gamma,file,digest ?? compiled.digest,seeds);
  return { ...report,machine:compiled.bindings.pressMachine };
}

// Independent service. Persist the actual receipt before answering the
// write. On loss, only a lookup of the same ticket can recover that row.
async function host(machine,folio,loss) {
  let now = 37;
  const recipient = new DatabaseSync(":memory:");
  const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"host",nowMs:() => now });
  try {
    recipient.exec("CREATE TABLE issues(tone TEXT, edition INTEGER, folio TEXT, PRIMARY KEY(tone,edition))");
    const runner = createRunner(machine,store,{ execSend({ kind,attemptId,claimGen,payload,timeoutMs }) {
      assert.equal(claimGen,1);
      if (kind === "Desk.issue") {
        assert.equal(attemptId,1);
        const { item:prior,pages } = payload;
        assert.equal(pages,42);
        recipient.prepare("INSERT INTO issues VALUES (?,?,?)").run(prior.tone,prior.edition,folio);
        if (loss) { now += timeoutMs; return { tag:"TimedOut" }; }
        return { tag:"Marked",value:{ prior,folio } };
      }
      assert.deepEqual([kind,attemptId,now],["Desk.trace",2,2037]);
      const { tone,edition } = payload.reference;
      const row = recipient.prepare("SELECT * FROM issues WHERE tone=? AND edition=?").get(tone,edition);
      return { tag:"Located",value:{ prior:{ tone:row.tone,edition:row.edition },folio:row.folio } };
    } });
    runner.create("ticket",{});
    const stats = await runner.pumpUntilQuiescent("ticket");
    assert.equal(stats.intentsDispatched,loss ? 2 : 1);
    return runner.getState("ticket").state;
  } finally { store.close(); recipient.close(); }
}

test("a differently named subset of write arguments locates one stored receipt",async t => {
  const r = await inspect(t);
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.explored.replays,4);
  const [sample] = r.samples;
  assert.deepEqual(sample.matching,[{ write:"item",read:"reference",type:"Ticket" }]);
  assert.deepEqual(sample.difference.path,["views","v1"]);
  assert.deepEqual(sample.control.field.path,["folio"]);
  assert.equal(sample.control.changed,"direct");
  assert.notEqual(sample.control.field.before,sample.control.field.after);
  for (const { direct,recovered } of [sample,sample.control]) {
    const { folio } = direct.history.inputs[0].event.payload;
    assert.deepEqual(recovered.history.inputs[1].event.payload,direct.history.inputs[0].event.payload);
    assert.deepEqual(recovered.history.inputs.map(x => [x.event.kind,x.atMs]),
      [["Desk.issue::TimedOut",2037],["Desk.trace::Located",2037]]);
    assert.deepEqual(direct.history.records,recovered.history.records);
    assert.equal(direct.history.records.length,1);
    for (const [loss,run] of [[false,direct],[true,recovered]]) {
      const actual = await host(r.machine,folio,loss);
      assert.deepEqual(actual,{ tag:"Filed",value:run.ending.views.v1 });
      assert.equal(actual.value,loss ? "olive" : folio);
    }
  }
});

test("private tags may change without any change to the public answer",async t => {
  const hidden = source.replace("terminal Pending","terminal Late(String) terminal Pending")
    .replace("Filed(m.prior.tone)","Late(m.folio)").replace("Filed(f) => f","Filed(f) => f Late(f) => f");
  const r = await inspect(t,hidden);
  assert.equal(r.status,"sampled",r.error);
  const [s] = r.samples;
  assert.notEqual(s.direct.ending.tag,s.recovered.ending.tag);
  assert.deepEqual(s.direct.ending.views,s.recovered.ending.views);
  assert.equal(s.difference,undefined);
  assert.equal((await inspect(t,source,r.program.digest)).status,"unverified");
});

test("one String key can constrain either String field without forcing both equal",async t => {
  const flat = source.replaceAll(": Ticket",": String").replace("m.prior.tone","m.prior")
    .replaceAll('Ticket { tone: "olive", edition: 3 }','"folio-1"');
  for (const [key,free] of [["prior","folio"],["folio","prior"]]) {
    const text = key === "prior" ? flat : flat.replace(/prior|folio/g,k => k === "prior" ? "folio" : "prior");
    const r = await inspect(t,text);
    assert.equal(r.status,"sampled",r.error);
    const [s] = r.samples;
    const reply = s.direct.history.inputs[0].event.payload;
    assert.equal(reply[key],s.write.payload.item);
    assert.notEqual(reply[free],reply[key]);
    assert.deepEqual(s.difference,{ path:["views","v1"],before:reply[free],after:reply[key] });
    assert.deepEqual(s.control.field.path,[free]);
  }
});

test("wire compatibility, ambiguous tags, different arguments or a denied lookup do not supply a pair",async t => {
  const other = source.replace("type Mark", "type Copy { prior: Ticket, folio: String }\ntype Mark")
    .replace("Located(Mark)","Located(Copy)");
  const ambiguous = source.replace("Marked(Mark)","Marked(Mark) | Delayed(Mark)")
    .replace("on Desk.issue::Marked(m)","on Desk.issue::Delayed(m) => enter Pending\n    on Desk.issue::Marked(m)");
  const wrong = source.replace('Desk.trace(Ticket { tone: "olive"','Desk.trace(Ticket { tone: "white"');
  const denied = source.replace("mark.prior == ref","mark.folio != mark.folio");
  for (const [text,gap] of [[other,"no shared payload type"],[ambiguous,"ambiguous reply type"],
    [wrong,"unmatched lookup arguments"],[denied,"ContractError"]]) {
    const r = await inspect(t,text);
    assert.equal(r.status,"unreached",r.error);
    assert.deepEqual(r.samples,[]);
    assert.ok(r.gaps.includes(gap),r.gaps.join(","));
  }
});

test("a swapped folio invisible to the recovered handler invalidates the replay",async t => {
  const store = SqliteGammaStore.prototype, original = store.dispatchEvent;
  t.mock.method(store,"dispatchEvent",function(machine,id,event) {
    if (event.kind === "Desk.trace::Located") event = { ...event,payload:{ ...event.payload,folio:"other" } };
    return original.call(this,machine,id,event);
  });
  const r = await inspect(t);
  assert.equal(r.status,"unverified");
  assert.match(r.error,/Different arguments, replies or clock/);
  assert.deepEqual(r.samples,[]);
});

test("a sampled real prefix exposes the pickup display change without a release comparison",async t => {
  const dir = scratch(t), prepared = join(dir,"field"), out = join(dir,"model");
  const prepare = resolve(import.meta.dirname,"../auto-holdout/field/pickup/prepare.mjs");
  assert.equal(invoke(dir,process.execPath,[prepare,prepared]).status,0);
  const file = join(prepared,"p14.gamma"), seeds = writeSeeds();
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--json","--out",out]).status,0);
  const checked = await crosscheck(gamma,file,out,undefined,undefined,undefined,seeds.observe);
  assert.equal(checked.status,"sampled",checked.error);
  const r = await receiptPaths(gamma,file,checked.program.digest,seeds);
  assert.equal(r.status,"sampled",r.error);
  const [s] = r.samples;
  assert.deepEqual(s.start.inputs.slice(1).map(x => x.event.kind),["Directory.locate::Assigned","Scan"]);
  assert.deepEqual(s.difference.path,["views","v1","detail"]);
  assert.deepEqual(s.control.field.path,["slip"]);
  assert.equal(s.control.changed,"direct");
  const proof = s.direct.history.inputs[0].event.payload;
  assert.deepEqual(proof,s.recovered.history.inputs[1].event.payload);
  assert.equal(s.difference.before,proof.slip);
  assert.equal(s.difference.after,proof.slot.lease);
});
