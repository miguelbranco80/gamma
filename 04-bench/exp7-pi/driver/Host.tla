---- MODULE Host ----
\* A live worker claims a write. The adapter throws before the lease expires.
\* Clock movement and work actually scheduled by the host are fair.
CONSTANTS WatchClaim, DeliverAlarm
VARIABLES row, due, scan, armed
vars == <<row, due, scan, armed>>

Init == /\ row = "Pending" /\ due = FALSE /\ scan = TRUE /\ armed = FALSE

Claim == /\ scan /\ row = "Pending"
         /\ row' = "Calling" /\ scan' = WatchClaim
         /\ UNCHANGED <<due, armed>>

Reject == /\ row = "Calling"
          /\ row' = "Lost"
          /\ UNCHANGED <<due, scan, armed>>

Arm == /\ scan /\ row \in {"Calling", "Lost"} /\ ~due
       /\ armed' = TRUE /\ scan' = FALSE
       /\ UNCHANGED <<row, due>>

Elapse == /\ row = "Lost" /\ ~due
          /\ due' = TRUE /\ UNCHANGED <<row, scan, armed>>

Alarm == /\ armed /\ due /\ DeliverAlarm
         /\ scan' = TRUE /\ armed' = FALSE
         /\ UNCHANGED <<row, due>>

Recover == /\ scan /\ due /\ row = "Lost"
           /\ row' = "Recovered" /\ scan' = FALSE /\ armed' = FALSE
           /\ UNCHANGED due

Drive == Claim \/ Arm \/ Recover
Next == Drive \/ Reject \/ Elapse \/ Alarm
Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Drive) /\ WF_vars(Reject) /\ WF_vars(Elapse) /\ WF_vars(Alarm)
Progress == (row = "Lost") ~> (row = "Recovered")
====
