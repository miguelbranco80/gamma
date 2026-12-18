import {readFileSync} from "node:fs";

export const code=readFileSync(new URL("kiln.gamma",import.meta.url),"utf8");

export const delayed=code.replace("type Board","type Hold { n: Pieces, since: Instant }\ntype Board")
  .replace("Checking(Pieces)","Checking(Hold)")
  .replace("enter Checking(packed)","enter Checking(Hold { n: packed, since: now })")
  .replace("if c.batch == batch {","if c.batch == batch && now > total.since {")
  .replace("stay Checking(c.pieces)","stay Checking(total with { n: c.pieces })")
  .replace("confirms(s, batch, total)","confirms(s, batch, total.n)")
  .replace("pieces: n,","pieces: n.n,");

export const gallery=`module Invites
version 1
type Slip { seat: String }
event { Withdraw }
external Gallery {
  send reserve(id: String, timeout: Duration) -> Done(Slip) | TimedOut | UncertainCrash
  send readonly fetch(id: String, timeout: Duration) -> Found(Slip) | TimedOut
}
states v1 { Entering Waiting(Bool) terminal Final(Bool) }
machine Invites(id: String) uses Gallery {
  init() => { send Gallery.reserve(id,timeout: 2s) enter Entering }
  state Entering {
    ignore Withdraw
    on Gallery.reserve::Done(s) => enter Final(true)
    on Gallery.reserve::{TimedOut | UncertainCrash} => { send Gallery.fetch(id,timeout: 2s) enter Waiting(true) }
  }
  state Waiting(active) {
    on Withdraw => stay Waiting(false)
    on Gallery.fetch::Found(s) => enter Final(active)
    on Gallery.fetch::TimedOut => enter Final(false)
  }
}
view v1 -> Bool { Entering | Waiting => false Final(b) => b }
`;
