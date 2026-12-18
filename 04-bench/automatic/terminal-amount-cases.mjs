import {readFileSync} from "node:fs";

export const source=readFileSync(new URL("../field-trial/packet/baseline.gamma",import.meta.url),"utf8");
export const display=source.replace("Some(s.entry.birds)","Some(if s.entry.birds > 0 { s.entry.birds - 1 } else { 0 })");
export const recovered=source.replace("on Atlas.find::Found(slip) => {\n      if confirms(entry, slip) { enter Published(slip) }",
  "on Atlas.find::Found(slip) => {\n      if confirms(entry, slip) { "+
  "enter Published(slip with { entry: entry with { birds: if entry.birds > 0 { entry.birds - 1 } else { 0 } } }) }");
