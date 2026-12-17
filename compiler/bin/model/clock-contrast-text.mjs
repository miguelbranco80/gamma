import {checkedClockContrasts} from "./clock-contrast.mjs";

const time=ms=>ms+" ms";
const effect=r=>r.commands.length?"queues "+r.commands[0].kind:"finishes in "+r.state.tag;

function contrast(row) {
  const [a,b,,alarm]=row.runs, {field,run}=row.alternative;
  const key=field.path.join(".")||"payload";
  return "At "+time(a.alarm.dueAtMs)+", "+row.event+" with "+key+" = "+JSON.stringify(field.before)+
    " → "+b.state.tag+", "+JSON.stringify(field.after)+" → "+run.state.tag+". "+
    a.alarm.name+" → "+alarm.state.tag+".";
}

function line(row) {
  const {kind,state,event,key,runs}=row;
  if (row.alternative) return contrast(row)+" Only that field changed. At "+time(runs[2].input.atMs)+
    ", the first input "+effect(runs[2])+".";
  const [a,b,c,alarm,otherAt]=runs, t=time(a.alarm.dueAtMs), name=a.alarm.name;
  const field=key==="saved"?"the saved date":key;
  const before=time(a.input.atMs);
  if (kind==="reset")
    return "Without "+event+", "+name+" fired at "+t+". With "+event+" at "+time(b.input.atMs)+
      ", "+field+" stayed at "+t+" but "+name+" was still pending, due at "+time(b.timers[0].dueAtMs)+".";
  if (kind==="expiry")
    return event+" at "+t+" queued "+b.commands[0].kind+". The worker immediately returned Expired without "+
      "calling the adapter. At "+before+" the adapter started.";
  if (kind==="dispatch")
    return event+" at "+t+" reached "+b.state.tag+" without queuing. At "+before+" it queued "+
      a.commands[0].kind+" and the adapter started at "+time(a.pump.atMs)+".";
  if (kind==="lanes")
    return "At "+t+" the same reply changed "+state+" data on "+event+" but left it unchanged on "+
      otherAt.input.event.kind+". Both changed it at "+before+" and neither did at "+time(c.input.atMs)+".";
  const extra=kind==="early"?" The stored time was "+time(a.saved)+".":"";
  return "At "+t+", "+event+" "+effect(b)+" while "+name+" finishes in "+alarm.state.tag+
    "."+extra+" At "+time(c.input.atMs)+", "+event+" "+effect(c)+".";
}

export function clockContrastLines(report,digest) {
  return checkedClockContrasts(report,digest).map(line);
}

// The brief already shows rearming and dispatch cutoffs elsewhere.
// Name the competing actions when they land at the same instant.
export function clockTies(report,digest) {
  return checkedClockContrasts(report,digest).flatMap(row=>{
    const {kind,event,runs}=row;
    if (row.alternative) {
      const summary="SQLite · "+contrast(row);
      if (summary.length<=126 && summary.replace(/\s+/g," ")===summary) return [summary];
    }
    const [a,b,,alarm,other]=runs;
    const start="SQLite at "+time(a.alarm.dueAtMs)+" · ";
    if (kind==="lanes") return [start+event+" changed saved data. "+other.input.event.kind+" left it unchanged."];
    if (kind!=="tie" && kind!=="early") return [];
    return [start+event+" "+effect(b)+" · "+a.alarm.name+" finishes in "+alarm.state.tag+"."];
  });
}
