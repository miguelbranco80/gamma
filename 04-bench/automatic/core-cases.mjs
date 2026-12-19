// Fixed from the adoption study. These are application programs, not
// branches in the analyzer. Vary syntax and behavior independently.
export const counts = ["4009","3999 + 10","211 * 19"].map(n =>
  "self >= " + n + " && self <= 8771").concat("self > 4008 && self < 8772");

export function rack(limit, init, update) {
  return `module Rack
version 1
type Count = Int where ${limit}
event { Next(Count) Show }
states v1 { Loading(Int) terminal Done(Int) }
machine Rack(lots: Count) {
  init() => enter Loading(${init})
  state Loading(s) {
    on Next(a) => stay Loading(${update})
    on Show => enter Done(123 / s)
  }
}`;
}
export const sound = [["lots - 4008","s"],["1","a - 4008"],["lots - 4008","a - 4008"]];
export const broken = [["lots - 4009","s"],["1","a - 4009"],["lots - 4008","s - 1"]];

export const lots = ["4009","3999 + 10","211 * 19","211 * 19"];
export function kiln(index, divisor, stay) {
  return `module Kiln
version 1
type Lot = Int where self == ${lots[index]}
external Yard { send readonly collect(timeout: Duration) -> Collected | TimedOut }
states v1 { Cooling(Int) terminal Done(Int) }
machine Kiln(batch: Lot) uses Yard {
  init() => {
    ${index === 3 ? "let seen = batch > 4008" : ""}
    send Yard.collect(timeout: 3s)
    enter Cooling(${divisor})
  }
  state Cooling(shelves) after 31d => Empty {
    on Yard.collect::{Collected | TimedOut} => ${stay ? "stay Cooling(shelves)" : "enter Done(1)"}
    on Empty => enter Done(120 / shelves)
  }
}
contract { liveness finish: always (in Cooling ~> in Done) }`;
}
export const decisions = [
  ["6",false,true], ["0",true,false], ["0",false,false],
  ["batch - 4009",false,false], ["batch - 4008",false,true]
];
