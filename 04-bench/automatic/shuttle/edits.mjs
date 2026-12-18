import {readFileSync} from "node:fs";
const source=readFileSync(new URL("trip.gamma",import.meta.url),"utf8");

function edit(from,to) {
  if (source.split(from).length!==2) throw Error("One source site required");
  return source.replace(from,to);
}
export const versions={
  base:source,
  original:edit("o.bus, party, timeout:","o.bus, initial, timeout:"),
  capacity:edit("o.bus, party, timeout:","o.bus, o.seats, timeout:"),
  oldFit:edit("o.seats < party","o.seats < initial"),
  newEcho:edit("o.asked != initial","o.asked != party"),
  partial:edit("r.passengers == party","r.passengers <= party"),
  reversed:edit("o.seats < party","party > o.seats")
};
