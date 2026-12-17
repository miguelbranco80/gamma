-- Model the durable effect of one committed, non-deferred decision.
-- An entry retires the prior generation even at the same time. Firing
-- consumes its row even if the handler stays. Reloading the same file
-- changes the boot and clock but preserves the committed rows.
namespace FixedAlarm

structure Alarm where
  generation : Nat
  due : Int

structure Worker (S : Type) where
  state : S
  active : Option Alarm
  boot : Nat
  now : Int

structure Decision (S : Type) where
  next : S
  entered : Bool
  fired : Bool
  arm : Option Alarm

variable {S Dates : Type}

def commit (w : Worker S) (atMs : Int) (d : Decision S) : Worker S :=
  { w with
    state := d.next
    now := atMs
    active := if d.entered then d.arm else if d.fired then none else w.active }

inductive History (allowed : S → Int → Decision S → Prop) : Worker S → Worker S → Prop where
  | start {w} : History allowed w w
  | reopen {first w} (past : History allowed first w) (id : Nat) (time : Int) :
    History allowed first { w with boot := id, now := time }
  | decide {first w d time} (past : History allowed first w) (ok : allowed w.state time d) :
    History allowed first (commit w time d)

-- The caller of this lemma must check EVERY edge returning to this
-- state. This is the obligation discharged per program by the SMT run.
-- Ignored inputs are stays. Rejected or rolled-back steps add no rows.
theorem original {allowed : S → Int → Decision S → Prop}
    {first last : Worker S} (waiting : S → Prop) (dates : S → Dates)
    (edges : ∀ s time d, allowed s time d → waiting d.next →
      waiting s ∧ d.entered = false ∧ d.fired = false ∧ dates d.next = dates s)
    (run : History allowed first last) (live : waiting last.state) :
    last.active = first.active ∧ dates last.state = dates first.state := by
  induction run with
  | start => exact ⟨rfl, rfl⟩
  | reopen _ _ _ ih => exact ih live
  | @decide w d time _ ok ih =>
    obtain ⟨prior, stay, quiet, copied⟩ := edges _ _ _ ok live
    obtain ⟨row, saved⟩ := ih prior
    refine ⟨?_, copied.trans saved⟩
    change (if d.entered then d.arm else if d.fired then none else w.active) = _
    rw [stay, quiet]
    exact row

#print axioms original
end FixedAlarm
