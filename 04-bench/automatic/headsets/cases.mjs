import {readFileSync} from "node:fs";

export const desk=readFileSync(new URL("desk.gamma",import.meta.url),"utf8");
const fieldless=desk.replace("Returning(Intake)","Returning").replaceAll("Returning(r)","Returning")
  .replace("enter Returning(Intake { before: n, offered: r.units })","enter Returning")
  .replace("on Locker.deposit::Refused => enter Ready(r.before)","on Locker.deposit::Refused => enter Audit");
const receive="if m.count <= r.offered { enter Ready(r.before + m.count) }";

export const variants={
  desk,
  empty:fieldless.replace("if r.units <= stock - n {","if n == 0 && r.units <= stock {")
    .replace(receive,"if m.count <= stock { enter Ready(m.count) }"),
  lost:fieldless.replace(receive,"if m.available <= stock { enter Ready(m.available) }"),
  stale:desk.replace("r.before + m.count","m.available"),
  asked:desk.replace("d.free + (d.reserved - k)","d.free"),
  offered:desk.replace("r.before + m.count","r.before + r.offered"),
  refused:desk.replace("Refused => enter Ready(d.free + d.reserved)","Refused => enter Ready(d.free)"),
  half:desk.replace("enter Ready(r.before + m.count)",
    "if m.count == 1 { enter Ready(m.available) } else { enter Ready(r.before + m.count) }"),
  double:desk.replace("r.before + m.count","r.before + m.count + m.count"),
  restore:desk.replace("free: n - t.units","free: stock - t.units"),
};

export const excess=desk.replace("r.units <= stock - n","r.units <= stock");
