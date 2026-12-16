// Scope is the *intersection* of the two sets of declared remote routes.
// Whether a rule changed and whether that breaks a saved case are distinct.
import { guardEvidence } from "./guard-evidence.mjs";
import { guardHistories } from "./guard-history.mjs";

export async function compareGuards(compiler,files,e,out) {
  if (e.compatibility?.status!=="compatible") return;
  const programs = [e.previousExecutions?.program,e.currentExecutions?.program];
  if (programs.every(p=>p?.ignoredEnforcements===0)) return;
  const digests = [e.previousInduction,e.currentInduction].map((p,i)=>programs[i]?.digest ?? p?.digest);
  const report = await guardEvidence(compiler,files,{out,digests:digests.every(Boolean) ? digests : undefined});
  if (report.error==="No retained remote enforcement") return;
  e.guardAdmission = report;
  const histories = await guardHistories(compiler,files,report);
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
  }
  const lost = report.checks.filter(c=>c.status==="loss");
  const shown = c=>witnesses.some(w=>w.operation===c.operation && w.reply===c.reply);
  const missing = lost.find(c=>!shown(c));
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
