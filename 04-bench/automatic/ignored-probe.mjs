export const probe = `module Probe
version 1
external Service { send readonly read(timeout: Duration) -> Found | TimedOut }
event { Keep Cancel }
states v1 { Waiting terminal Done }
machine Probe uses Service {
  init() => { send Service.read(timeout: 1s) enter Waiting }
  state Waiting after 5ms => Tick {
    on Keep => stay Waiting
    on Cancel => enter Done
    ignore Tick
    on Service.read::Found => enter Done
    ignore Service.read::TimedOut
  }
}`;

export const v2 = s => s.replace("version 1", "version 2").replace("machine Probe", `states v2 { Waiting terminal Done }
migrate v1 -> v2 { Waiting => Waiting Done => Done }
machine Probe`);
