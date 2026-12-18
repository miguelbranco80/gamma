import {checkedBalanceContrast} from "./balance-contrast.mjs";

function describe(row) {
  const {left,result:{diff,visible,final,sameWait}}=row;
  const [,,early,caller,late]=left.inputs;
  const field=[early.event.kind,...diff.path.slice(3)].join(".");
  const request=left.calls[1].kind;
  const last=late.event.kind;
  return ["Only "+field+" changed ("+diff.before+" → "+diff.after+"). Before "+caller.event.kind+
    ", "+visible.path.join(".")+" was "+visible.before+" vs "+visible.after+".",
    caller.event.kind+" queued the same "+request+". "+(sameWait?
      "Even before its reply, all seven checked tables matched.":"The waiting states still differed."),
    "The same "+last+" reply left both views at "+final+"."+(sameWait?"":" All seven checked tables now matched.")];
}

export function shortBalanceContrast(report,digest) {
  const row=checkedBalanceContrast(report,digest);
  if (!row) return [];
  const [first,...rest]=describe(row);
  return ["SQLite · "+first,...rest];
}

export function balanceContrastLines(report,digest) {
  const row=checkedBalanceContrast(report,digest);
  if (!row) return [];
  const payload=row.left.inputs[4].event.payload;
  return [describe(row).join(" ")+" The common reply was "+JSON.stringify(payload)+
    ". The stored rows alone cannot distinguish the earlier values. External records can still differ."];
}
