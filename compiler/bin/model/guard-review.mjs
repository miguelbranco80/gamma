// Scope is the *intersection* of the two sets of declared remote routes.
// Whether a rule changed and whether that breaks a saved case are distinct.
import { guardEvidence } from "./guard-evidence.mjs";
import { guardHistories } from "./guard-history.mjs";
import { guardProvenance } from "./guard-provenance.mjs";

const sameRoute = (a,b)=>a.operation===b.operation && a.reply===b.reply;

export function checkIssued(proof,histories) {
  if (proof?.status!=="analyzed") return;
  for (const saved of histories?.witnesses ?? []) {
    const row=proof.checks.find(c=>c.status==="preserved" && sameRoute(c,saved));
    if (!row) continue;
    proof.status="disagreement";
    proof.error="A replayed rejection contradicts the proof about issued requests for "+saved.operation;
    return;
  }
}

export async function compareGuards(compiler,files,e,out) {
  if (e.compatibility?.status!=="compatible") return;
  const programs = [e.previousExecutions?.program,e.currentExecutions?.program];
  if (programs.every(p=>p?.ignoredEnforcements===0)) return;
  const digests = [e.previousInduction,e.currentInduction].map((p,i)=>programs[i]?.digest ?? p?.digest);
  const report = await guardEvidence(compiler,files,{out,digests:digests.every(Boolean) ? digests : undefined});
  if (report.error==="No retained remote enforcement") return;
  e.guardAdmission = report;
  const issued = guardProvenance(compiler,files,report,out);
  if (issued) e.guardProvenance = issued;
  const histories = await guardHistories(compiler,files,report,issued);
  checkIssued(issued,histories);
  if (histories) e.guardHistories = histories;
}

export function printGuards(e,value,log=console.log) {
  const report = e.guardAdmission;
  if (!report) return;
  const witnesses = e.guardHistories?.witnesses ?? [];
  if (report.status==="disagreement") {
    log("  The generated command or reply validator contradicts its model.");
    return;
  }
  for (const w of witnesses.slice(0,2)) {
    const at = w.command.status+" "+w.operation+" #"+w.command.attemptId;
    const why = w.phase==="reopen" ? "the candidate rejects this saved request on startup" :
      "the candidate rejects "+w.event.kind+" and leaves the request "+w.after.status;
    log("  SQLite · "+at+" worked before. Now "+why+".");
    log("    Request "+value(w.command.payload)+(w.event ? " · simulated reply "+value(w.event.payload ?? w.reply) : ""));
    if (w.before.queued?.length && !w.after.queued.length) {
      log("    Only the previous build queued "+w.before.queued[0].operation+". The Writer never ran.");
    }
    if (w.before.caller?.resumed && !w.after.caller.resumed) {
      log("    The previous Writer resumed "+w.queue.operation+" by echoing the simulated reply. With the candidate, the same caller stayed in "+w.after.caller.state+".");
    }
  }
  const lost = report.checks.filter(c=>c.status==="loss");
  const proof = e.guardProvenance;
  const safe = proof?.status==="analyzed" ? proof.checks.filter(c=>c.status==="preserved") : [];
  if (safe.length) {
    const name=c=>c.operation+(c.reply ? "::"+c.reply : "");
    const covered=safe.slice(0,3).map(name).join(", ")+(safe.length>3 ? " and "+(safe.length-3)+" more" : "");
    log("  The guard is stricter for "+covered+". It preserves admission for requests the previous code issued.");
    log("    Assumes fresh starts, unchanged requests and context. Reply checks require an admitted request.");
    if (safe.some(c=>c.assigned))
      log("    The Writer proof covers one or two assigned callers, including the change of queue head after a reply.");
  }
  if (proof?.error) log("  Could not confirm preservation of issued requests.",proof.error);
  const missing = lost.find(c=>![...witnesses,...safe].some(w=>sameRoute(w,c)));
  if (missing) {
    const target = missing.operation+(missing.reply ? "::"+missing.reply : "");
    log("  The new rules reject an old input for "+target+". No saved instance reproduced that rejection.");
  }
  if (report.status==="extended") log("  The new guards admit additional exchanges on retained operations.");
  if (report.status==="equal") log("  Both releases admit the same guarded commands and replies on the checked remote operations.");
  const open = report.checks.filter(c=>c.status==="unverified");
  if (open.length || report.error)
    log("  Part of the remote guard comparison remains open.",report.error ?? open[0].reason);
}
