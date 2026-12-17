-- One write, one cold SQLite owner. The row survives until selection.
-- The worker runs through the decision without errors or another crash.
-- This models its next action for this attempt, without predicting a reply
-- or restricting new requests from the handler.
namespace Restart

inductive Status where
  | pending
  | dispatched (otherBoot : Bool) (leaseUntil : Int)
  | retired

inductive Decision (Body : Type) where
  | skip
  | call (body : Body) (timeout : Nat)
  | expired
  | uncertainCrash

variable {Body : Type}

-- On the pending path the clock and ownership check are after claiming.
-- On the dispatched path the clock is the recovery scan's sample.
def pump (status : Status) (current : Bool) (now : Int)
    (body : Body) (timeout : Nat) (cutoff : Option Int) : Decision Body :=
  match status with
  | .pending =>
    if current then
      match cutoff with
      | none => .call body timeout
      | some due => if due ≤ now then .expired else .call body timeout
    else .skip
  | .dispatched otherBoot lease =>
    if otherBoot || decide (lease ≤ now) then .uncertainCrash else .skip
  | .retired => .skip

def inTime (now : Int) : Option Int → Prop
  | none => True
  | some due => ¬ due ≤ now

theorem starts (status : Status) (current : Bool) (now : Int)
    (body : Body) (timeout : Nat) (cutoff : Option Int) :
    pump status current now body timeout cutoff = .call body timeout ↔
    status = .pending ∧ current = true ∧ inTime now cutoff := by
  constructor
  · intro h
    cases status with
    | retired => contradiction
    | dispatched otherBoot lease =>
      rw [pump] at h
      split at h <;> contradiction
    | pending =>
      cases current with
      | false => contradiction
      | true =>
        refine ⟨rfl, rfl, ?_⟩
        cases cutoff with
        | none => exact True.intro
        | some due =>
          intro late
          change (if due ≤ now then Decision.expired else .call body timeout) = _ at h
          rw [if_pos late] at h
          contradiction
  · rintro ⟨rfl, rfl, timely⟩
    cases cutoff with
    | none => rfl
    | some due =>
      change ¬ due ≤ now at timely
      exact if_neg timely

theorem pending (body : Body) (timeout : Nat) (now : Int) :
    pump .pending true now body timeout none = .call body timeout :=
  (starts ..).mpr ⟨rfl, rfl, True.intro⟩

theorem abandoned (body : Body) (timeout : Nat) (now lease : Int) (cutoff : Option Int) :
    pump (.dispatched true lease) false now body timeout cutoff = .uncertainCrash := rfl

-- The two exits leave the same local state, once before calling the
-- adapter and once after the recipient saves but before a reply commits.
-- Local steps can include crashes, clocks, choices and even further replies.
-- Both relations see only local state. Every send adds one recipient record
-- and can return the same answer regardless of earlier recipient records.
variable {State : Type}

inductive Prefix (step send : State → State → Prop) : State → Nat → State → Nat → Prop where
  | start {s n} : Prefix step send s n s n
  | advance {s n t k u} : Prefix step send s n t k → step t u → Prefix step send s n u k
  | save {s n t k u} : Prefix step send s n t k → send t u → Prefix step send s n u (k+1)

variable {step send : State → State → Prop} {s t : State} {n k : Nat}

theorem mirror (run : Prefix step send s n t k) : Prefix step send s (n+1) t (k+1) := by
  induction run with
  | start => exact .start
  | advance _ move ih => exact .advance ih move
  | save _ move ih => exact .save ih move

-- Even one possible finite recovery that delivers the missing write
-- permits a duplicate from the indistinguishable post-save exit.
theorem noBlindGuarantee {before after : State} (same : before = after)
    (delivery : ∃ t k, Prefix step send before 0 t k ∧ 0 < k) :
    ∃ t k, Prefix step send after 1 t k ∧ 1 < k := by
  cases same
  obtain ⟨u, count, run, positive⟩ := delivery
  exact ⟨u, count+1, mirror run, Nat.succ_lt_succ positive⟩

#print axioms starts
#print axioms pending
#print axioms abandoned
#print axioms mirror
#print axioms noBlindGuarantee
end Restart
