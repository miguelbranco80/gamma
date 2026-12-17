import {checkedRetryContrasts} from "./retry-contrast.mjs";

function line({start,field,run,timeout,earlier}) {
  const via=run.inputs[timeout+1]?.event.kind;
  const event=via?"timeout and "+via:"timeout";
  return run.first.kind+"."+field.path.join(".")+" · "+JSON.stringify(field.before)+" → "+JSON.stringify(field.after)+
    " after "+event+". Changing only start."+start.path.join(".")+" made both calls use "+JSON.stringify(field.after)+
    ". The saved "+run.states[0].tag+" data matched at both calls within each run."+
    (earlier?" An earlier request also changed. The simulated replies stayed fixed.":"");
}

export function retryContrastLines(report,digest) {
  return checkedRetryContrasts(report,digest).map(line);
}

export function shortRetry(report,digest) {
  const [row]=checkedRetryContrasts(report,digest);
  if (!row) return;
  const {start,field,run}=row;
  const line=run.first.kind+"."+field.path.join(".")+" · same "+run.states[0].tag+
    " data on retry. Changing start."+start.path.join(".")+" changed this field on try 1 only."+
    (row.earlier?" Earlier call changed too.":"");
  return {line,row};
}
