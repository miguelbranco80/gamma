import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";

export const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
export const parcel = `module Parcel
version 1
type Mark = Instant
type Card { inspect_by: Mark, use_by: Instant }
external Desk {
  send file(card: Card, timeout: Duration, safe_until: Instant) -> Filed | Expired | TimedOut | UncertainCrash
}
states v1 { Waiting Filing terminal Success terminal Missed }
fn edge(c: Card) -> Instant {
  if c.inspect_by < c.use_by { c.inspect_by } else { c.use_by }
}
machine Parcel(a: Instant,b: Instant) uses Desk {
  init() => enter Waiting
  state Waiting after 60ms => Start {
    on Start => {
      let card = Card { inspect_by: a, use_by: b }
      send Desk.file(card, timeout: 20ms, safe_until: edge(card))
      enter Filing
    }
  }
  state Filing {
    on Desk.file::Filed => enter Success
    on Desk.file::{Expired | TimedOut | UncertainCrash} => enter Missed
  }
}`;
export const later = parcel.replace(" < c.use_by"," > c.use_by");
export const fixed = parcel.replace("edge(card)","card.use_by");

export function example(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-dates-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"parcel.gamma");
  writeFileSync(file,source);
  return { dir,file };
}
