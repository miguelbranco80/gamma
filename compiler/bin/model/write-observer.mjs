// A separate SQLite recipient either appends the exact handoff once or
// receives nothing. It never invents an answer to a follow-up read.
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { commitStep } from "./guided-replay.mjs";
import { publicResult, methodOf,requireThat,same } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";

function receive(file,call,record) {
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE received(method TEXT, body TEXT)");
    if (record) db.prepare("INSERT INTO received VALUES (?,?)").run(methodOf(call.kind),JSON.stringify(call.payload));
  } finally { db.close(); }
}

function records(file,command,record) {
  const db = new DatabaseSync(file,{ readOnly:true });
  try {
    const rows = db.prepare("SELECT method,body FROM received").all()
      .map(r => ({ method:r.method,payload:JSON.parse(r.body) }));
    const expected = { method:methodOf(command.kind),payload:command.payload };
    requireThat(same(rows,record ? [expected] : []),"Recipient differs from the queued write");
    return rows;
  } finally { db.close(); }
}

export function terminal(p,state) {
  requireThat(p.machine.terminalTags.has(state.tag),"The machine has not finished");
  const views = Object.fromEntries(Object.entries(p.views).map(([k,view]) => [k,view(state)]));
  const result = publicResult(p.machine, state, views);
  return { tag:state.tag,views,...(result && { result }) };
}

function row(store,c) {
  const r = store.db.prepare("SELECT * FROM outbox WHERE instance_id='sample' AND attempt_id=?").get(c.attemptId);
  requireThat(r?.kind === c.kind && same(JSON.parse(r.payload_json),c.payload) &&
    r.timeout_ms === c.timeoutMs && r.readonly === Number(c.readonly) && r.safe_until_ms === (c.safeUntilMs ?? null),
    "Different persisted request");
  return { ...r };
}

const live = store => store.db.prepare("SELECT attempt_id FROM outbox WHERE instance_id='sample' " +
  "AND status IN ('Pending','Dispatched') ORDER BY attempt_id").all().map(r => r.attempt_id);

export async function handoff(run,c,atMs,boot) {
  const { store } = run;
  requireThat(same(live(store),[c.attemptId]),"Need one live request");
  const before = row(store,c);
  if (before.status === "Pending") {
    requireThat(before.claim_gen === 0,"A claim was previously abandoned");
    await run.claim([{ kind:c.kind,attemptId:c.attemptId,claimGen:1 }]);
  }
  const claimed = row(store,c);
  const observed = run.calls.filter(x => x.attemptId === c.attemptId);
  const claim = { instanceId:"sample",...c,safeUntilMs:c.safeUntilMs ?? null,claimGen:1,atMs,boot };
  requireThat(same(observed,[claim]) && store.ownsClaim(claim) &&
    claimed.status === "Dispatched" && claimed.claim_gen === 1 && claimed.boot_id === store.bootId &&
    claimed.lease_until_ms === atMs + store.leaseDurationMs && (c.safeUntilMs === undefined || c.safeUntilMs > atMs),
    "Could not confirm the live handoff");
  return { claimed,call:observed[0] };
}

export function retired(run,c,before,status) {
  const actual = row(run.store,c);
  requireThat(same(actual,{ ...before.claimed,status }) && !run.store.ownsClaim(before.call),
    "The matching attempt was not retired");
}

// All inputs come from generated decisions. A crash input only instructs
// the runner to reopen. The new owner must itself commit UncertainCrash.
export async function writeHistory(p,prefix,{ lost,last },record,onCommit) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-write-"));
  const log = join(dir,"recipient.db");
  const witness = { dbPath:join(dir,"machine.db"),states:[],reboots:[],reclaims:[] };
  try {
    return await scriptedRun(p,async run => {
      const inputs = [];
      async function deliver(step) {
        const actual = await commitStep(run,step);
        requireThat(same(run.state(),step.frame.state),"Different committed state");
        onCommit?.(run.store.db);
        inputs.push({ atMs:step.input.atMs,...actual });
      }
      for (const step of prefix) await deliver(step);
      const frame = prefix.at(-1).frame;
      const [write] = frame.pending;
      const sent = await handoff(run,write,frame.now,1);
      requireThat(run.calls.filter(c => !c.readonly && methodOf(c.kind) === methodOf(write.kind)).length === 1,
        "Earlier write to the same method");
      const start = { inputs:inputs.slice(),state:run.state(),calls:run.calls.slice(),emits:run.emits.slice() };
      receive(log,sent.call,record);
      let read,follow;
      if (lost) {
        const owner = run.store.bootId;
        await deliver(lost);
        retired(run,write,sent,"Settled");
        const reboot = lost.input.event.kind.endsWith("::UncertainCrash");
        requireThat(witness.reboots.length === Number(reboot) && reboot === (owner !== run.store.bootId),
          "Did not observe the required owner change");
        if (last) {
          [read] = lost.frame.pending;
          requireThat(read?.readonly && lost.frame.pending.length === 1,"Missing single follow-up read");
          follow = await handoff(run,read,lost.input.atMs,reboot ? 2 : 1);
        }
      }
      if (last) {
        await deliver(last);
        retired(run,read ?? write,follow ?? sent,last.input.event.attemptId ? "Settled" : "Cancelled");
      }
      requireThat(!live(run.store).length && run.calls.length === start.calls.length + Number(!!read),
        "Additional live work or another dispatched write");
      const ending = terminal(p,run.state());
      const history = { inputs:inputs.slice(prefix.length),steps:run.trace.slice(prefix.reduce((n,s) => n+s.steps.length,0)),
        reboots:witness.reboots,read:follow?.call,emits:run.emits.slice(start.emits.length),
        writeStatus:row(run.store,write).status,readStatus:read && row(run.store,read).status,
        records:records(log,write,record) };
      return { start,write:sent.call,ending,history };
    },{ startMs:prefix[0].input.atMs,witness });
  } finally { rmSync(dir,{ recursive:true,force:true }); }
}
