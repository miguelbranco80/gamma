// A replacement can leave both the saved clock and the due date equal.
// Track the original generation as well. If any edge can enter this tag
// again, an equality between the two clocks would not settle the question.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {callerTable} from "./caller-actions.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {layoutCheck} from "./event-options.mjs";
import {tryAlarm} from "./fixed-alarm-run.mjs";
import {and,or} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const seal=({evidence,...body})=>hash(JSON.stringify(body));
const bytes=4<<20;
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

// A date inside None has no value. Compare presence first, then the
// payload only when both copies are present.
function different(h,r,{key,marker}) {
  const before=h.vars[key],after=r.updates[key];
  requireThat(before && (h.shape[key]??h.slots[key])==="Instant","Unknown saved date "+key);
  const a=h.vars[marker],b=r.updates[marker];
  if (marker) {
    requireThat(a && b && h.slots[marker]==="Bool","Missing presence for "+key);
    if (b==="false") return a;
  }
  requireThat(after,"Unresolved saved date "+key);
  const changed="(distinct "+before+" "+after+")";
  return marker ? or(["(distinct "+a+" "+b+")",and([a,b,changed])]) : changed;
}

function inspect(plan,p,init,timer) {
  // Reconcile every source handler with the decision inventory. This
  // also excludes deferrals. In particular a delayed, already-consumed
  // firing cannot arrive from an earlier state with the same alarm name.
  const {live,rows}=callerTable(plan,p);
  const {state,event:alarm,delayMs}=timer, m=p.machine, src=m.source.states[state];
  const dest=plan.states.find(d=>d.tag===state);
  const [entry]=init.routes;
  requireThat(live.includes(state) && entry.entered && entry.when==="true" &&
    same(timer,plan.timers.find(t=>t.state===state)) && src.timer===alarm && !src.ignoreTimer &&
    Object.hasOwn(src.on,alarm) && m.inputs.timers.has(alarm) && !m.inputs.events.has(alarm) &&
    Number.isSafeInteger(delayMs) && delayMs>=0,"Missing or ignored opening alarm");
  layoutCheck(p.layout,dest,{saved:p.layout.states[m.version][state]},true);
  const dates=[];
  for (const [key,type] of Object.entries({...dest.shape,...dest.slots})) {
    if (type!=="Instant") continue;
    const marker=key.includes("#")?key.split(".#Some")[0]+".#isSome":undefined;
    if (marker) requireThat(dest.slots[marker]==="Bool" && entry.updates[marker],"Missing opening presence");
    requireThat(entry.updates[key] || marker && entry.updates[marker]==="false","Incomplete initial date");
    dates.push({key,...marker && {marker}});
  }
  const [site,extra]=init.sites.filter(s=>s.kind==="timer");
  requireThat(init.domain && init.valid && init.vars.now && site?.safe && !extra &&
    site.when==="true" && site.label==="arm "+alarm,"Missing alarm check");
  const opens=and([init.domain,init.valid]);
  const safe="(<= (- 9007199254740991) (+ "+init.vars.now+" "+delayMs+") 9007199254740991)";
  let script="; Initial alarm "+alarm+" in "+state+" · "+plan.digest+"\n"+plan.smt+
    "; A possible start, then a different overflow check for the alarm?\n"+
    query(and([opens,site.safe]))+query(and([opens,"(xor "+site.safe+" "+safe+")"]));
  const claim={state,alarm,delayMs,dates,line:init.line,
    ignored:rows.filter(r=>r.state===state && r.kind==="ignore").map(r=>r.event),routes:[]};
  const targets=[];
  for (const h of plan.handlers) {
    if (h.from===null) continue;
    for (const r of h.routes) {
      if (r.to!==state && h.from!==state) continue;
      // A firing retires its row even on a stay. Reentry always allocates
      // a fresh row, including after a detour through another state.
      const kind=r.to!==state?"exit":r.entered?"entry":h.event===alarm?"spent":"stay";
      const row={from:h.from,event:h.event,line:r.line,to:r.to,kind};
      claim.routes.push(row);
      if (kind==="exit") continue;
      requireThat(h.domain && r.when && (r.entered || h.from===state),"Missing wait condition");
      const bad=kind!=="stay" ? "true" : or(dates.map(date=>different(h,r,date)));
      // Use the entire base domain, including arbitrary input and reply
      // payloads and arbitrary decision times. No restriction to timely
      // events, the values from a witness, or a bounded number of steps.
      const goal=and([r.when,bad]);
      row.check=targets.length+2;
      targets.push({h,goal,target:row});
      script+="; "+h.from+" + "+h.event+" L"+r.line+" · "+kind+" · violation?\n"+
        query(and([h.domain,goal]));
      requireThat(script.length<=bytes,"Alarm proof too large");
    }
  }
  const expected=solve(script,{bytes}).split("\n");
  requireThat(expected.length===targets.length+2 && expected[0]==="sat" && expected[1]==="unsat" &&
    expected.every(x=>x==="sat" || x==="unsat"),"Incomplete initial alarm proof");
  const issues=targets.filter(t=>expected[t.target.check]==="sat");
  return {claim,issues,script,expected};
}

export async function fixedAlarm(compiler,file,digest,e={},out) {
  const report={digest,status:"unverified",
    scope:"After a fresh start, whenever the initial timed state is stored, is its original alarm active with the same ID and due date, with all saved Instants unchanged?",
    limits:"Successful commits, one owner, same program and durable database across restarts. Trusts lowering, scalar terms, Z3 and SQLite timer, rollback and reopen semantics. The dates need not agree. No guarantee of firing, service time, priority or upgrades."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const [init,other]=plan.handlers.filter(h=>h.from===null);
    const timer=plan.entryTimers.find(t=>init?.routes.some(r=>r.to===t.state));
    if (!timer) return;
    requireThat(digest && plan.digest===digest,"Missing alarm digest");
    report.status="open";
    requireThat(!other && init.routes.length===1,"Expected one direct timed start");
    const p=await enforcedProgram(compiler,file);
    const {claim,issues,script,expected}=inspect(plan,p,init,timer);
    const proof={digest:hash(script),expected};
    const fresh=await enforcedProgram(compiler,file,p);
    const example=tryAlarm(p,fresh,plan,claim,issues);
    if (!example) {
      report.error=issues.length?"Possible change at "+issues.map(t=>"L"+t.target.line).join(", ")+
        ". No input example confirmed it in SQLite.":"No SQLite start and reopen example";
      return report;
    }
    if (out) {
      proof.file="fixed-alarm.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    Object.assign(report,{status:example.change?"moved":"proved",claim,proof,example});
    report.evidence=seal(report);
  } catch (error) {
    if (error instanceof CoverageError || error instanceof RequestMismatch) report.status="disagreement";
    report.error=error.message.slice(0,200);
  }
  return report;
}

export function checkedFixedAlarm(report,digest) {
  if (!digest || report?.digest!==digest || !["proved","moved"].includes(report.status) ||
    !report.proof?.digest || !report.example?.reopened?.length || report.evidence!==seal(report)) return;
  const {claim,proof:{expected},status,example}=report;
  const checks=claim.routes.filter(r=>r.kind!=="exit");
  if (!same(expected.slice(0,2),["sat","unsat"]) || expected.length!==checks.length+2 ||
      !checks.every((r,i)=>r.check===2+i) || (status==="moved")!==!!example.change ||
      (status==="proved")!==expected.slice(2).every(x=>x==="unsat")) return;
  return claim;
}

export function fixedAlarmLines(report,digest) {
  const c=checkedFixedAlarm(report,digest);
  if (!c) return [];
  const changed=report.example.change;
  if (!changed) {
    const dates=c.dates.length>1?", due time and saved dates":c.dates.length?", due time and saved date":" and due time";
    return ["While in "+c.state+", inputs and same-database restarts keep the original "+c.alarm+
      " timer"+dates+". It can fire late."];
  }
  const {event,before,after,dates}=changed;
  const left=report.example.reopened.some(r=>r.state!==c.state);
  const who=event.includes("::")?"simulated "+event:event;
  const head="SQLite · "+(left?"Leaving and returning to "+c.state:who)+" ";
  const due=before.dueAtMs===after.dueAtMs?"Same due time, "+before.dueAtMs+" ms.":
    "Due "+before.dueAtMs+" → "+after.dueAtMs+" ms.";
  if (before.timerId!==after.timerId) return [head+"replaced "+c.alarm+". "+due+
    (dates.length?" Saved time changed.":c.dates.length?" Saved time unchanged.":"")];
  const [k]=dates;
  const name=k==="saved"?"the saved date":k.replace(".#Some",".value");
  const show=value=>value===null?"absent":value+" ms";
  return [head+"changed "+name+" from "+show(before.dates[k])+" to "+show(after.dates[k])+
    ". "+c.alarm+" unchanged."];
}
