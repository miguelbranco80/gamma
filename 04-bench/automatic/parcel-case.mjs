export const parcel=`module Parcel version 1
event { DropLeft DropRight Change(String) Dispatch }
external Recorder {
  send readonly scan(label: String, timeout: Duration) -> Done | TimedOut
  send readonly mark(label: String, timeout: Duration) -> Done | TimedOut
}
states v1 { Ready { left: Option<String>, right: Option<String> } Busy terminal Finished }
machine Parcel(batch: String) uses Recorder {
  init() => enter Ready { left: Some("📦:" + batch), right: Some(batch + ":雪") }
  state Ready(s) after 3s => LastCall {
    on DropLeft => stay Ready { left: None, right: s.right }
    on DropRight => stay Ready { left: s.left, right: None }
    on Change(n) => if n == "bad" {
      stay Ready { left: s.left, right: s.right }
    } else { stay Ready(s) }
    on Dispatch | LastCall => {
      if let Some(x) = s.left { send Recorder.scan(x, timeout: 1s) }
      if let Some(y) = s.right { send Recorder.mark(y, timeout: 1s) }
      enter Busy
    }
  }
  state Busy {
    ignore DropLeft, DropRight, Change, Dispatch
    on Recorder.scan::{Done | TimedOut} | Recorder.mark::{Done | TimedOut} => enter Finished
  }
}
contract {
  enforce scan_ok on Recorder.scan(x) => x == "📦:" + batch
  enforce mark_ok on Recorder.mark(y) => y == batch + ":雪"
}`;
