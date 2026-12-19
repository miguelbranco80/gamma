-- Count one operation of one fresh instance. A projection on a single
-- attempt works too. A commit touching several rows expands to several
-- moves. Rollback and irrelevant activity leave all six counts unchanged.
namespace Worker

-- Parameters in order: readonly, queued so far, pending, dispatched,
-- runners yet to call, accepted replies so far, adapter calls so far.
-- Dropping keys and allowing stale workers to finish after retirement
-- enlarges the schedules. The two bounds still have to hold.
inductive Run (readOnly : Bool) : Nat → Nat → Nat → Nat → Nat → Nat → Prop where
  | start : Run readOnly 0 0 0 0 0 0
  | issue {q p d u a c : Nat} : Run readOnly q p d u a c →
      Run readOnly (q+1) (p+1) d u a c
  -- A committed Pending → Dispatched change returns one element to pump.
  | claim {q p d u a c : Nat} : Run readOnly q (p+1) d u a c →
      Run readOnly q p (d+1) (u+1) a c
  -- Only reads go back to Pending. Losing a write can produce a reply
  -- without ever starting the adapter.
  | reset {q p d u a c : Nat} (can : readOnly = true) : Run readOnly q p (d+1) u a c →
      Run readOnly q (p+1) d u a c
  | settle {q p d u a c : Nat} : Run readOnly q p (d+1) u a c →
      Run readOnly q p d u (a+1) c
  | cancelPending {q p d u a c : Nat} : Run readOnly q (p+1) d u a c →
      Run readOnly q p d u a c
  | cancelClaim {q p d u a c : Nat} : Run readOnly q p (d+1) u a c →
      Run readOnly q p d u a c
  -- executeClaim either leaves before the call, or invokes execSend and
  -- continues only with reply handling. No lease or ownership test needed.
  | skip {q p d u a c : Nat} : Run readOnly q p d (u+1) a c →
      Run readOnly q p d u a c
  | invoke {q p d u a c : Nat} : Run readOnly q p d (u+1) a c →
      Run readOnly q p d u a (c+1)

variable {m : Bool} {q p d u a c k : Nat}

theorem retirements (r : Run m q p d u a c) : a + d + p ≤ q := by
  induction r with
  | start => exact Nat.le_refl 0
  | issue _ ih => exact Nat.succ_le_succ ih
  | claim _ ih => rw [Nat.add_succ, Nat.succ_add]; exact ih
  | reset _ _ ih => rw [Nat.add_succ, Nat.succ_add] at ih; exact ih
  | settle _ ih => rw [Nat.succ_add]; exact ih
  | cancelPending _ ih => exact Nat.le_trans (Nat.le_succ _) ih
  | cancelClaim _ ih =>
    rw [Nat.add_succ, Nat.succ_add] at ih
    exact Nat.le_trans (Nat.le_succ _) ih
  | skip _ ih | invoke _ ih => exact ih

theorem handoffs (r : Run m q p d u a c) (write : m = false) : c + u + p ≤ q := by
  induction r with
  | start => exact Nat.le_refl 0
  | issue _ ih => exact Nat.succ_le_succ ih
  | claim _ ih => rw [Nat.add_succ, Nat.succ_add]; exact ih
  | reset can _ _ => rw [write] at can; contradiction
  | settle _ ih | cancelClaim _ ih => exact ih
  | cancelPending _ ih => exact Nat.le_trans (Nat.le_succ _) ih
  | skip _ ih =>
    rw [Nat.add_succ, Nat.succ_add] at ih
    exact Nat.le_trans (Nat.le_succ _) ih
  | invoke _ ih => rw [Nat.succ_add]; exact ih

theorem direct (r : Run false q p d u a c) (limit : q ≤ k) : c ≤ k :=
  Nat.le_trans (Nat.le_add_right c u) (Nat.le_trans (Nat.le_add_right _ p)
    (Nat.le_trans (handoffs r rfl) limit))

-- The program can also prove a queue limit relative to the number
-- of handled replies to another operation, including a retried read.
theorem triggered {q' p' d' u' a' c' handled : Nat}
    (source : Run m q' p' d' u' a' c') (limit : q' ≤ k)
    (each : handled ≤ a') (relation : q ≤ handled)
    (dest : Run false q p d u a c) : c ≤ k := by
  apply direct dest
  exact Nat.le_trans relation (Nat.le_trans each
    (Nat.le_trans (Nat.le_add_right _ d') (Nat.le_trans (Nat.le_add_right _ p')
      (Nat.le_trans (retirements source) limit))))

-- These are examples in the model. At most once allows zero.
theorem noCall : Run false 1 0 0 0 1 0 :=
  .settle (.skip (.claim (.issue .start)))

theorem repeatRead (n : Nat) : Run true 1 1 0 0 0 n := by
  induction n with
  | zero => exact .issue .start
  | succ _ prev => exact .reset rfl (.invoke (.claim prev))

#print axioms retirements
#print axioms handoffs
#print axioms direct
#print axioms triggered
#print axioms noCall
#print axioms repeatRead
end Worker
