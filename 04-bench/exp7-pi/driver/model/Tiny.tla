---- MODULE Tiny ----
VARIABLE bit
Spec == (bit = FALSE) /\ [][bit' = ~bit]_bit
Constant == FALSE ~> TRUE
Varying == (bit /\ ~bit) ~> (bit \/ ~bit)
Wrong == TRUE ~> FALSE
====
