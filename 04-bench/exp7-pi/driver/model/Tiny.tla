---- MODULE Tiny ----
VARIABLE bit
Flip == bit' = ~bit
Spec == (bit = FALSE) /\ [][Flip]_bit
Fair == Spec /\ WF_bit(Flip)

Constant == FALSE ~> TRUE
Varying == (bit /\ ~bit) ~> (bit \/ ~bit)
Wrong == TRUE ~> FALSE
BothTrue == TRUE ~> TRUE
BothFalse == FALSE ~> FALSE
Impossible == bit ~> FALSE
Empty == FALSE ~> bit
Success == bit ~> TRUE
Rises == TRUE ~> bit
Falls == bit ~> ~bit
====
