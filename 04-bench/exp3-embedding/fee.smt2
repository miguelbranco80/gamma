; Exact cents in the host domain. Search for a violation, then test a bad split.
(set-logic QF_LIA)
(declare-const gross Int)
(assert (and (<= 1 gross) (<= gross 9007199254740991)))
(define-fun fee () Int (div gross 100))
(define-fun correct ((charge Int) (net Int)) Bool
  (and (= (+ charge net) gross) (> net 0) (>= charge 0)
       (<= (* 100 charge) gross) (< gross (* 100 (+ charge 1)))))
(push)
(assert (not (correct fee (- gross fee))))
(check-sat)
(pop)
(assert (not (correct fee (+ 1 (- gross fee)))))
(check-sat)
