import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { timerAlignment } from "../../compiler/bin/model/timer-alignment.mjs";
import { replyWindows } from "../../compiler/bin/model/reply-windows.mjs";

export const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

export async function check(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-race-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  const { bindings,digest } = await compile(gamma,file);
  const alignment = await timerAlignment(gamma,file,digest,dir);
  assert.equal(alignment.status,"analyzed",alignment.error);
  const result = await replyWindows(gamma,file,alignment,dir);
  if (result) {
    assert.equal(result.status,"analyzed",result.error);
    assert.equal(result.program.digest,digest);
  }
  return { file,dir,bindings,alignment,result,row:result?.rows[0] };
}

export const gallery = `module Gallery
version 1
external Jury {
  send readonly inspect(code: String, timeout: Duration) -> Pass(String) | Reject | TimedOut
}
states v1 {
  Open { cutoff: Instant, prize: Option<String> }
  terminal Award(String)
  terminal Closed
}
machine Gallery(entry: String) uses Jury {
  init() => {
    send Jury.inspect(entry, timeout: 250ms)
    enter Open { cutoff: now + 100ms, prize: None }
  }
  state Open(s) after 100ms => Seal {
    on Jury.inspect::Pass(value) => if now < s.cutoff {
      stay Open { cutoff: s.cutoff, prize: Some(value) }
    } else { stay Open(s) }
    on Jury.inspect::{Reject | TimedOut} => stay Open(s)
    on Seal => match s.prize {
      Some(name) => enter Award(name)
      None => enter Closed
    }
  }
}
view v1 -> String {
  Open => "waiting"
  Award(w) => "awarded"
  Closed => "closed"
}`;

export const lanes = `module Duet
version 1
external Hall {
  send readonly judge(tune: String, timeout: Duration) -> Score(Nat) | TimedOut lanes(a,b)
}
states v1 {
  Play { end: Instant, first: Option<Nat>, second: Option<Nat> }
  terminal First
  terminal Second
  terminal NoneWon
}
machine Duet(a: String, b: String) uses Hall {
  init() => {
    send Hall.judge.a(a, timeout: 1s)
    send Hall.judge.b(b, timeout: 1s)
    enter Play { end: now + 83ms, first: None, second: None }
  }
  state Play(p) after 83ms => Medal {
    on Hall.judge.a::Score(x) => if now < p.end {
      stay Play(p with { first: Some(x) })
    } else { stay Play(p) }
    on Hall.judge.b::Score(y) => if p.end >= now {
      stay Play(p with { second: Some(y) })
    } else { stay Play(p) }
    on Hall.judge.a::TimedOut => stay Play(p)
    on Hall.judge.b::TimedOut => stay Play(p)
    on Medal => match p.first {
      Some(n) => enter First
      None => match p.second { Some(m) => enter Second None => enter NoneWon }
    }
  }
}`;
