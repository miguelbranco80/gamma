import assert from "node:assert/strict";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";

// No mutation names or expected verdicts enter this file. Each application gets
// the same schedules for every variant. Delayed responses finish after others in
// the same runner.pump round. A lost reply commits at the recipient, throws,
// closes SQLite and gives the reopened store a new boot ID.
export async function replay(app, mod, dir) {
  const machine = mod[app + "Machine"];
  const view = mod[app + "Views"].v1;
  const trials = [];
  async function trial(schedule, args, adapter, exercise) {
    let ms = 100, boot = 0, runner;
    const trace = [];
    let proof;
    function open() {
      const store = new SqliteGammaStore({
        dbPath: join(dir, trials.length + ".db"), bootId: String(++boot), nowMs: () => ms,
        onTrace: step => trace.push(ms + " " + step.eventKind + " -> " + step.stateTag),
      });
      runner = createRunner(machine, store, {
        async execSend({ kind, payload, attemptId, claimGen }) {
          if (kind === "Press.proof") proof = { attemptId, claimGen };
          trace.push(ms + " send " + kind + " " + JSON.stringify(payload));
          const result = await adapter({ kind, payload, ms, trace });
          trace.push(ms + " reply " + kind + " " + JSON.stringify(result));
          return result;
        },
        execEmit: assert.fail,
      });
    }
    const id = "case";
    function reopen(reason) {
      runner.store.close();
      trace.push(ms + " reopen " + reason);
      open();
    }
    const state = () => runner.getState(id).state;
    const host = {
      at(t) { assert(t >= ms); ms = t; },
      dispatch(kind, payload) { runner.dispatch(id, { kind, payload }); },
      async pump() {
        await runner.pumpUntilQuiescent(id, 8);
        assert.notEqual(runner.wake(id).kind, "RunnableNow", "schedule did not settle");
      },
      async drive() {
        try {
          await host.pump();
          return;
        } catch (error) {
          if (error.message !== "lost reply") throw error;
        }
        reopen("after lost reply");
        await host.pump();
      },
      async reclaimProof() {
        const [claim] = runner.store.claimPendingOutbox(id, ms);
        assert.equal(claim.kind, "Press.proof");
        reopen("with an abandoned read");
        await host.pump();
        assert.equal(proof.attemptId, claim.attemptId);
        assert.notEqual(proof.claimGen, claim.claimGen);
        for (const { attemptId, claimGen } of [claim, proof]) {
          const reply = runner.dispatch(id, { kind: "Press.proof::Ready", payload: "Dr Lin", attemptId, claimGen });
          assert(!reply.accepted && reply.duplicate);
        }
        trace.push(ms + " stale and duplicate reads refused");
      },
      answer: () => view(state()),
      wake: () => runner.wake(id).kind,
    };
    open();
    try {
      assert.throws(() => runner.store.withTransaction(() => {
        runner.create(id, args);
        throw new Error("before commit");
      }), /before commit/);
      reopen("after rollback");
      assert.equal(runner.getState(id), null);
      runner.create(id, args);
      reopen("before dispatch");
      const { issue, facts } = await exercise(host);
      trials.push({ schedule, issue, facts, state: state().tag, view: host.answer(), wake: runner.wake(id), trace });
    } finally {
      runner.store.close();
    }
  }
  await programs[app](trial);
  return trials;
}

const programs = { badge, returns, checklist, appointment, lending, reserve };
async function badge(trial) {
  for (const schedule of ["direct", "refresh", "jitter", "lost-append", "lost-dedup"]) {
    const ledger = [];
    let lose = schedule.startsWith("lost");
    async function press({ kind, payload, ms, trace }) {
      if (kind === "Press.proof") return { tag: "Ready", value: "Dr Lin" };
      const prior = ledger.find(row => row.order === payload.order);
      if (kind === "Press.receipt") return prior ? { tag: "Found", value: prior.code } : { tag: "Missing" };
      assert.equal(kind, "Press.print");
      if (schedule === "lost-dedup" && prior) return { tag: "Printed", value: prior.code };
      const code = "P" + (ledger.length + 1);
      ledger.push({ ...payload, code, ms });
      trace.push(ms + " press committed " + code);
      if (lose) { lose = false; throw new Error("lost reply"); }
      return { tag: "Printed", value: code };
    }
    await trial(schedule, { order: "O7", person: "p12" }, press, async host => {
      if (schedule === "jitter") await host.reclaimProof();
      else await host.pump();
      host.at(6100);
      if (schedule === "refresh") host.dispatch("Refresh");
      host.at(7099);
      await host.drive();
      host.at(schedule === "jitter" ? 7107 : 7100);
      await host.drive();
      const issue =
        !ledger.length ? (host.wake() === "Blocked" ? "stranded" : "late") :
        ledger[0].ms < 7100 ? "early" :
        ledger.length > 1 ? "duplicate" :
        ledger[0].text !== "Dr Lin" ? "caption" :
        host.answer() === "See registration" ? "receipt" :
        host.answer() !== "Badge P1" ? "answer" : null;
      return { issue, facts: { ledger } };
    });
  }
}

async function returns(trial) {
  for (const schedule of ["direct", "delayed-timeout"]) {
    const filed = new Set();
    let timeout = schedule === "delayed-timeout";
    async function desk({ kind, payload, trace }) {
      assert.equal(kind, "Desk.return_item");
      if (timeout && payload.code === "A") {
        timeout = false;
        await setImmediate();
        return { tag: "TimedOut" };
      }
      filed.add(payload.code);
      trace.push("filed " + payload.code);
      return { tag: "Filed" };
    }
    await trial(schedule, { first: "A", second: "B" }, desk, async host => {
      await host.pump();
      const issue = host.answer() !== "All clear" ? "stranded"
        : filed.has("A") && filed.has("B") ? null : "loan";
      return { issue, facts: { filed: [...filed] } };
    });
  }
}

async function checklist(trial) {
  for (const schedule of ["both", "absent-first", "absent-last"]) {
    async function catalog({ kind, payload }) {
      assert.equal(kind, "Catalog.exists");
      const permit = payload.ref === "permit-7";
      if (permit === (schedule !== "absent-first")) await setImmediate();
      return { tag: permit && schedule !== "both" ? "Absent" : "Listed" };
    }
    await trial(schedule, { pass: "pass-5", permit: "permit-7" }, catalog, async host => {
      await host.pump();
      const expected = schedule === "both" ? "Ready" : "Blocked";
      const issue = host.answer() === "Checking" ? "stranded"
        : host.answer() !== expected ? "premature" : null;
      return { issue, facts: { expected } };
    });
  }
}

async function appointment(trial) {
  for (const schedule of ["before", "exact", "expiry"]) {
    await trial(schedule, {}, assert.fail, async host => {
      const { deadline } = host.answer();
      assert(deadline > 100);
      if (schedule === "expiry") {
        host.at(deadline - 1);
        await host.pump();
        const before = host.answer().status;
        host.at(deadline);
        await host.pump();
        const issue = before !== "waiting" || host.answer().status !== "no-show" ? "timer" : null;
        return { issue, facts: { before, deadline } };
      }
      host.at(schedule === "before" ? deadline - 1 : deadline);
      host.dispatch("CheckIn");
      const expected = schedule === "before" ? "checked-in" : "no-show";
      return { issue: host.answer().status === expected ? null : "boundary", facts: { deadline, expected } };
    });
  }
}

async function lending(trial) {
  for (const patron of ["Lin", "Ida"]) {
    await trial("issue-" + patron, {}, assert.fail, async host => {
      host.dispatch("Hold", { patron: "Lin" });
      host.dispatch("Issue", { patron });
      const afterIssue = host.answer().status;
      host.dispatch("Hold", { patron: "Ren" });
      const expected = patron === "Lin" ? "Issued to Lin" : "Held for Lin";
      return { issue: afterIssue === expected ? null : "patron", facts: { patron, afterIssue, expected } };
    });
  }
}

async function reserve(trial) {
  const request = { operation: "op7", room: "R7", slot: "3pm", customer: "Lin" };
  for (const schedule of ["occupied", "direct", "lost", "adapter-swap"]) {
    let row = schedule === "occupied" ? { key: "old", room: "R7", slot: "3pm", customer: "Ida" } : null;
    async function calendar({ kind, payload, trace }) {
      if (kind === "Calendar.check") return { tag: "Known" };
      if (kind === "Calendar.claim" && !row) {
        row = { ...payload, customer: schedule === "adapter-swap" ? "Ren" : payload.customer };
        trace.push("calendar committed " + JSON.stringify(row));
        if (schedule === "lost") throw new Error("lost reply");
      }
      return row?.room === payload.room && row.slot === payload.slot
        ? { tag: "Holder", value: row.key } : { tag: "Empty" };
    }
    await trial(schedule, request, calendar, async host => {
      await host.drive();
      const issue = schedule === "occupied" ? (host.answer().status === "Conflict" ? null : "conflict")
        : row?.customer !== request.customer ? "customer"
        : host.answer().status !== "Booked" ? "booking" : null;
      return { issue, facts: { row } };
    });
  }
}
