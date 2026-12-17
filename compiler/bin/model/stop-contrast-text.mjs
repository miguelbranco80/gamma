import {checkedStopContrasts} from "./stop-contrast.mjs";

function line({caller,trigger,before,after,write,recorded,ending}) {
  const event=caller.event.kind;
  const views=Object.values(ending.views);
  const answer=JSON.stringify(ending.result??(views.length===1?views[0]:ending.views));
  const shown=answer.length<=88?" returned "+answer:" finished in "+ending.tag;
  const lost=recorded.read?" After the timeout, "+event+" retired "+recorded.read.kind+".":"";
  return "At "+caller.atMs+" ms, "+event+" in "+before.state+shown+" before any write was queued. "+
    "When "+trigger.event.kind+" ran first, "+write.kind+" reached the test adapter at "+write.atMs+" ms. "+
    "The same "+event+" in "+after.state+" gave that answer with zero or one record at the test recipient."+lost;
}

export function stopContrastLines(report,digest) {
  return checkedStopContrasts(report,digest).map(line);
}

export function shortStop(report,digest) {
  const [row]=checkedStopContrasts(report,digest);
  if (!row) return;
  const {caller,before,after,ending,write}=row;
  const line=caller.event.kind+" in "+before.state+" and "+after.state+" → same "+ending.tag+
    " answer. After "+write.kind+" handoff the test recipient had 0 or 1 record.";
  return {line,row};
}
