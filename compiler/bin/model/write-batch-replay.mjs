// Only the real runner can claim and settle a request here. Replay at
// one instant with ordinary answers. The ordinary and close-observing
// builds must agree on all commits, including local cancellation.
import { sameValue } from "../../../runtime/src/index.ts";
import { decision, commitStep } from "./guided-replay.mjs";
import { requireThat, same } from "./load.mjs";
import { checkCommands } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

function snapshot(run) {
  return ["envelopes","outbox","timers","deferred_inbox","consumed_events","machine_owners"].map(table=>
    run.store.db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
}

async function replay(p,{init,nodes,bodies},path,observer) {
  return scriptedRun(p,async run=>{
    let frame;
    const committed = [], issued = [], answers = [], closes = [];
    const answered = new Set(), settled = new Set();
    const event = (c,reply) => ({kind:c.kind+"::"+reply,attemptId:c.attemptId,claimGen:1});
    for (const edge of [null,...path]) {
      const before = frame, command = before?.pending[edge.slot];
      const input = edge ? {atMs:0,event:event(command,edge.reply)} : {atMs:0,init};
      if (edge) {
        await run.claim(before.pending.map(c=>event(c,edge.reply)));
        for (const c of before.pending) {
          const call = run.calls.find(a=>a.attemptId===c.attemptId);
          requireThat(call && run.store.ownsClaim(call) && sameValue(call.payload,c.payload),
            "Missing or different active claim");
        }
      }
      const step = decision(p,before,input);
      const expected = nodes[edge?.to ?? 0];
      requireThat(step.frame && step.steps.length===1 && same(step.frame.state,expected.state) &&
        same(step.frame.pending.map(({attemptId,...c})=>c),expected.pending),"Batch step changed on replay");
      frame = step.frame;
      if (observer) observer.length = 0;
      await commitStep(run,{input,steps:step.steps});
      const rows = checkCommands(run,issued,step);
      if (edge) {
        settled.add(command.attemptId);
        const cancelled = edge.entered ? before.pending.filter(c=>c!==command) : [];
        const index = bodies.findIndex(b=>sameValue(b,command.payload));
        if (index>=0) answered.add(index);
        requireThat(same([...answered].sort(),expected.answered),"Batch answer coverage changed");
        answers.push({event:input.event,body:command.payload,cancelled:cancelled.map(c=>c.attemptId)});
        if (observer) closes.push(observer.splice(0).map(({state,event:e,line,ordinal,handle})=>{
          requireThat(state===before.state.tag && e.kind===input.event.kind && e.attemptId===command.attemptId &&
            e.claimGen===1 && e.payload===undefined,"Observed close belongs to a different reply");
          return {state,line,ordinal,handle};
        }));
        // Deliver late ordinary answers to the actual cancelled claims.
        // Even the owner's revision and the fresh queue must stay put.
        const prior = snapshot(run);
        for (const c of cancelled) {
          const late = await run.step({atMs:0,event:event(c,edge.reply)});
          requireThat(!late.steps.length && same(prior,snapshot(run)) && !observer?.length,
            "A cancelled claim committed a late answer");
        }
      }
      const live = new Set(frame.pending.map(c=>c.attemptId));
      requireThat(rows.every(r=>r.status===(settled.has(r.attemptId) ? "Settled" : live.has(r.attemptId)
        ? r.claimGen ? "Dispatched" : "Pending" : "Cancelled")) &&
        same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context) &&
        run.store.db.prepare("SELECT next_attempt_id AS n FROM envelopes WHERE id='sample'").get().n===frame.next,
        "SQLite changed the batch state, cancellation or counter");
      committed.push(snapshot(run));
    }
    const terminal = run.state();
    requireThat(!frame.pending.length && p.machine.terminalTags.has(terminal.tag),"Expected completed batch");
    const views = Object.fromEntries(Object.entries(p.views).map(([v,read])=>[v,read(terminal)]));
    return {closes,committed,calls:run.calls,claims:run.claims,answers,terminal,views};
  });
}

export async function confirmBatch({plain,observed,views,closes},data,paths) {
  const pair = [];
  let calls;
  for (const path of paths) {
    const original = await replay({machine:plain,views},data,path);
    const {closes:observations,...checked} = await replay({machine:observed,views},data,path,closes);
    requireThat(same(original,{...checked,closes:[]}),"The close observer changed the batch replay");
    calls ??= original.calls;
    requireThat(same(calls,original.calls),"Different adapter calls across the two schedules");
    const {answers,terminal,views:publicViews} = original;
    const unanswered = data.bodies.filter(b=>!answers.some(a=>sameValue(a.body,b)));
    pair.push({answers:answers.map((a,i)=>({...a,closes:observations[i]})),unanswered,terminal,views:publicViews});
  }
  const [a,b] = pair;
  requireThat(!a.unanswered.length && b.unanswered.length && same(a.terminal,b.terminal) && same(a.views,b.views) &&
    a.answers[0].event.kind===b.answers[0].event.kind && same(a.answers[0].closes,b.answers[0].closes) &&
    same(a.answers.slice(1),b.answers.slice(1)) &&
    a.answers[0].cancelled.includes(b.answers[0].event.attemptId) &&
    b.answers[0].cancelled.includes(a.answers[0].event.attemptId),"Different outcomes or missing sibling cancellation");
  return pair;
}
