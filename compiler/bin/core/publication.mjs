// A counterfactual at a real handoff. Back up the claimed row before
// returning the synthetic adapter reply. Each branch must consume the
// very same event through ordinary dispatch, without another send.
import { copyFileSync } from "node:fs";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { hash,requireThat,same } from "../model/load.mjs";
import { saved } from "./saved.mjs";
import { prefix } from "./tickets.mjs";

export class PublicationError extends Error {}

const digest = value=>hash(JSON.stringify(value));
const stopped = "interrupted caller publication";

function interrupt(db,id) {
  db.exec("CREATE TEMP TABLE stop_caller (caller TEXT)");
  db.prepare("INSERT INTO stop_caller VALUES (?)").run(id);
  db.exec(`CREATE TEMP TRIGGER stop_resume AFTER UPDATE ON main.envelopes
    WHEN NEW.id = (SELECT caller FROM stop_caller) AND NEW.ver > OLD.ver
    BEGIN SELECT RAISE(ABORT,'${stopped}'); END;`);
}

export function checkPublication({task,worker,file,now,event,actual}) {
  const before = saved(file), {active,assigned} = prefix(before);
  const ticket = assigned[0];
  const result = actual.tickets.find(t=>same(t.route,ticket?.route));
  requireThat(ticket && result && Object.hasOwn(result,"answer") &&
    same(ticket.subject,result.subject),"Missing published head");
  const claim = before.commands.find(c=>c.instance_id === active && c.attempt_id === event.attemptId);
  requireThat(claim?.status === "Dispatched" && claim.claim_gen === event.claimGen &&
    claim.kind === event.kind.split("::")[0],"Missing claim before publication");
  const expected = {subject:ticket.subject,answer:result.answer};
  const report = {route:digest(ticket.route),evidence:digest(expected),before:digest(before)};
  for (const which of ["accepted","refused","interrupted"]) {
    const dbPath = file+"-"+which, verified = [], resumed = [], traces = [];
    copyFileSync(file,dbPath);
    const store = new SqliteGammaStore({dbPath,bootId:claim.boot_id,nowMs:()=>now,
      onTrace:t=>traces.push(t.eventKind)});
    try {
      const observed = {...task,step(...args) {
        resumed.push(structuredClone(args[1]));
        return task.step(...args);
      }};
      store.linkWriter(observed,worker,(subject,answer)=>{
        verified.push(structuredClone({subject,answer}));
        return which !== "refused" && same({subject,answer},expected);
      });
      if (which === "interrupted") interrupt(store.db,ticket.route[0]);
      requireThat(same(saved(dbPath),before),"Different publication cut on reopen");
      const dispatch = ()=>store.dispatchEvent(worker,active,structuredClone(event));
      let applied,error;
      try { applied = dispatch(); } catch (e) { error = e; }
      if (which === "accepted") {
        requireThat(applied?.accepted && same(saved(dbPath),actual),"Different publication with identical approval");
        const duplicates = traces.length;
        const again = dispatch();
        requireThat(!again.accepted && again.duplicate && traces.length === duplicates,
          "Settled publication repeated");
      } else {
        const message = which === "refused" ? "Unconfirmed local evidence" : stopped;
        requireThat(error?.message === message && !traces.length,"Missing rollback for "+which+" publication");
      }
      requireThat(same(verified,[expected]),"Different or missing evidence at "+which+" publication");
      requireThat(which === "refused" ? !resumed.length : resumed.length === 1 &&
        resumed[0].kind === task.local.reply && same(resumed[0].payload,result.answer),
        "Unexpected caller resumption at "+which+" publication");
    } finally { store.close(); }
    const reopened = saved(dbPath);
    requireThat(same(reopened,which === "accepted" ? actual : before),
      "Different durable state after "+which+" publication");
    report[which] = digest(reopened);
  }
  return report;
}

export function publicationChecks({queue,controls=[],published},trace) {
  const cuts = queue.flatMap((c,i)=>c.phase === "publish" ? [i] : []);
  requireThat(published === cuts.length && same(cuts,controls.map(c=>c.cut)),
    "Missing or extra publication controls");
  return controls.map(c=>{
    const {route,accepted,tickets} = queue[c.cut];
    const ticket = tickets.find(t=>same(t.route,route));
    const {subject,answer,ok} = accepted;
    requireThat(ticket && ok === true && same(subject,ticket.subject) && same(answer,ticket.answer) &&
      c.route === digest(route) && c.evidence === digest({subject,answer}),
      "Publication control belongs to another receipt");
    requireThat(c.before && c.accepted && c.before !== c.accepted &&
      c.refused === c.before && c.interrupted === c.before,"Invalid rollback control");
    return {trace,...c};
  });
}
