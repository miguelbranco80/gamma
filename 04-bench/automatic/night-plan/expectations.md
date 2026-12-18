# NightPlan predeclared objective

An observatory requests a telescope slot. The initial write must deliver the supplied proposal code, target catalogue identifier, requested optical filter and minimum duration in minutes to the scheduler. If the scheduler gives no usable reply after timeout or worker loss, look up the proposal by code exactly once. Never repeat the write. A receipt licenses "Scheduled" on either path if and only if it identifies that proposal, catalogue object and filter, grants at least the requested duration, and confirms guiding by either human or automatic control. Every other completed decision says "Contact the desk". No further inputs. Treat a truthful persisted scheduler row as the physical result. Separately exercise a broken host that returns the requested filter despite storing the wrong filter.

The proposed request has code N173, catalogue M101, filter Ha and duration 13. Each fresh run starts with no allocations. For ordinary grants use the actual requested data, guiding automatic only. Vary one published field, unless testing the alternative guiding methods. Try at least these samples on three paths, immediate, timeout and recovering after persisted scheduler write without a Gamma acknowledgement.

| Sample | Truthful scheduler response relative to actual arguments | Correct answer |
| --- | --- | --- |
| exact | 13 minutes, automatic guide only | Scheduled |
| extended | 14 minutes | Scheduled |
| short | 12 minutes | Contact the desk |
| manual | manual guide only | Scheduled |
| both | both guide types | Scheduled |
| neither | no guiding | Contact the desk |
| neighbor | grant refers to another proposal | Contact the desk |
| wrongFilter | filter OIII | Contact the desk |
| wrongObject | catalogue M51 | Contact the desk |
| noSlot | no row committed, Full or Absent | Contact the desk |
| concealed | row has OIII, both adapters report Ha | Contact the desk from the row, Scheduled from the receipt |

## Edits and expected misses

Each edit starts from main. The approval rule has deliberately been kept outside the Gamma program.

* Main accepts the four positive examples on all three paths. C factors and reorders the test in a shared helper. It should be equivalent on every typed receipt. A change of proof coverage alone should never be read as a changed decision.
* A recovers an allocation with the right object but wrong filter. Exactly two false approvals on wrongFilter, one after timeout and one on a new worker. No direct divergence.
* B drops proposal identity on both paths. Three false approvals of neighbor even when the lookup was issued under the right code.
* D submits the catalogue ID as the filter on every run. An honest grant for those incorrect arguments goes to the desk. Every write is wrong, independently of the later decision. The otherwise positive four examples on all three paths now fail to obtain a correct scheduled allocation. Distinguish these from wrong application choices about an actual receipt.
* E misses an exact duration only on the immediate path. Three false rejections, exact, manual and both. The extended case is a positive control.
* F stops requiring any evidence of guiding in recovery. Exactly two false approvals of neither. A single field change from auto-only is enough to show the problem. Manual-only must still work.

Concealed is scored separately from Gamma mistakes. A true single-file negative example will require a concrete acknowledgement or event sequence making the divergence understandable, or a precise proved change that implies it. Count status separately. Watch specifically for terms such as "full agreement" or "same result" whose scope a reviewer can easily mistake. Do not count a numeric risk score, missing assertion, list of possible outcomes, unvalidated solver candidate, unmatched status, or sample unrelated to the concern as a diagnosis. Mark an on-point distinction without a complete explanation partial.
