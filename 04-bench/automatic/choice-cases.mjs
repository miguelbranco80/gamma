import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { choiceLaws } from "../../compiler/bin/model/choice-law.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";

export const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");

export function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-choice-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"only.gamma");
  writeFileSync(file,source);
  return {file,dir,run:()=>choiceLaws(gamma,file,undefined,dir)};
}

export function prove(result,dir,expected) {
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.rows.length,1);
  const [row] = result.rows;
  assert.equal(row.status,"proved",row.reason??result.gaps.join(" "));
  rerunProof(row,dir,expected);
  return row;
}

export function rerunProof(row,dir,expected) {
  const script = readFileSync(join(dir,row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.deepEqual(row.proof.expected,expected);
  const rerun = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(rerun.status,0,rerun.stdout+rerun.stderr);
  assert.deepEqual(rerun.stdout.trim().split(/\s+/),expected);
}

export function radioProgram(condition="a.peak_db > b.peak_db || (a.peak_db == b.peak_db && a.lag < b.lag)",extra="") {
  return `
module Spectrum
version 1
type Reading { peak_db: Int, lag: Duration, ${extra}band: String }
type Window { short_wave: Option<Reading>, fm: Option<Reading> }
event {
  CaptureA { sample: Reading }
  CaptureB { sample: Reading }
  Mix
}
states v1 { Live(Window) terminal Played(Reading) terminal Silence }
machine Radio {
  init() => enter Live(Window { short_wave: None, fm: None })
  state Live(s) {
    on CaptureA(e) => stay Live(s with { short_wave: Some(e.sample) })
    on CaptureB(e) => stay Live(s with { fm: Some(e.sample) })
    on Mix => {
      match s.short_wave {
        None => match s.fm {
          None => enter Silence
          Some(b) => enter Played(b)
        }
        Some(a) => match s.fm {
          None => enter Played(a)
          Some(b) => {
            if ${condition} {
              enter Played(a)
            } else { enter Played(b) }
          }
        }
      }
    }
  }
}
`;
}
