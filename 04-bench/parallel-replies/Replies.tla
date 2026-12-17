------------------------- MODULE Replies -------------------------
EXTENDS Naturals, Sequences, Decisions

\* A command number identifies all fields including the transport settings.
\* Positions, including positions holding identical commands, are distinct.
\* Turn changes even when a retry would otherwise stutter. Billed counts
\* all sends up to five, one beyond the largest allowed batch.
\* image = <<saved state, ordered queue, launch bodies answered so far>>
\* last = <<position, reply, entry bit, actual command, observed closes>>
VARIABLES image, last, turn, watch, billed
vars == <<image, last, turn, watch, billed>>
q == image[2]
Init ==
    /\ image = Initial /\ last = <<0,0,0,0,0>> /\ turn = 0
    /\ watch \in 0..Len(q) /\ billed = Len(q)

\* A rule gives the old state, tag, new state, entry bit, sends and closes.
Reply(i, r) ==
    LET rest == SubSeq(q,1,i-1) \o SubSeq(q,i+1,Len(q))
        fresh == r[5]
        pending == (IF r[4]=1 THEN <<>> ELSE rest) \o fresh
        body == Credit[q[i]]
        extra == IF r[2] \in Ordinary /\ body # 0 THEN {body} ELSE {}
    IN /\ image' = <<r[3],pending,image[3] \cup extra>>
       /\ last' = <<i,r[2],r[4],q[i],r[6]>>
       /\ turn' = 1-turn
       /\ billed' = IF billed+Len(fresh)>5 THEN 5 ELSE billed+Len(fresh)
       \* Independently mark any live attempt. Follow its index until
       \* it answers or entry cancels it. Never transfer a mark to a retry.
       /\ IF watch=0 THEN watch' \in 0..Len(pending)
          ELSE watch' = IF r[4]=1 \/ i=watch THEN 0
                        ELSE IF i<watch THEN watch-1 ELSE watch

Next ==
    \/ \E i \in DOMAIN q, r \in Rules : r[1]=image[1] /\ Reply(i,r)
    \/ image[1] \in Done /\ UNCHANGED vars

\* New requests append at the tail. While one request survives, every
\* head reply strictly decreases its rank. Entry discharges the whole queue.
Service == Next /\ (last'[1]=1 \/ last'[3]=1)
Spec == Init /\ [][Next]_vars /\ WF_vars(Service)
EveryAttempt == [](watch # 0 => <> (watch=0))
Bound == Len(q)<=4 /\ watch<=Len(q) /\ (image[1] \in Done => q = <<>>)
=============================================================================
