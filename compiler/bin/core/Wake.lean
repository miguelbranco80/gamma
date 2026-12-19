-- The rows, the boot and the held generations stay fixed. Only the
-- clock changes. A handler, an adapter return or a restart needs a new
-- snapshot. No premise here requires the host to poll the database.
namespace Gamma.Wake

inductive Work where
  | pending
  | timer (due : Int)
  | sent (sameBoot held : Bool) (lease : Int)
  | retired

-- A separate definition of which individual operations can run.
def enabled (t : Int) : Work → Prop
  | .pending => True
  | .timer d => d ≤ t
  | .sent false _ _ => True
  | .sent true true _ => False
  | .sent true false d => d ≤ t
  | .retired => False

def available (xs : List Work) (t : Int) : Prop :=
  ∃ x ∈ xs, enabled t x

inductive Advice where
  | blocked
  | ready
  | later (due : Int)

def Correct (now : Int) (xs : List Work) : Advice → Prop
  | .blocked => ∀ t, now ≤ t → ¬available xs t
  | .ready => available xs now
  | .later d => now < d ∧ available xs d ∧ ∀ t, now ≤ t → t < d → ¬available xs t

def start (now : Int) : Work → Option Int
  | .pending => some now
  | .timer d => some d
  | .sent here held d => if !here then some now else if held then none else some d
  | .retired => none

def earlier : Option Int → Option Int → Option Int
  | none, y => y
  | x, none => x
  | some a, some b => if a ≤ b then some a else some b

def next (now : Int) : List Work → Option Int
  | [] => none
  | x :: xs => earlier (start now x) (next now xs)

def advise (now : Int) (xs : List Work) : Advice :=
  match next now xs with
  | none => .blocked
  | some d => if d ≤ now then .ready else .later d

def byTime (t : Int) : Option Int → Prop
  | none => False
  | some d => d ≤ t

variable {now t : Int}

theorem one (x : Work) (h : now ≤ t) :
    byTime t (start now x) ↔ enabled t x := by
  cases x with
  | retired | timer => exact Iff.rfl
  | pending => exact ⟨fun _ => trivial, fun _ => h⟩
  | sent here held =>
    cases here
    · exact ⟨fun _ => trivial, fun _ => h⟩
    · cases held <;> exact Iff.rfl

theorem combine (x y : Option Int) :
    byTime t (earlier x y) ↔ byTime t x ∨ byTime t y := by
  cases x with
  | none => cases y <;> exact ⟨Or.inr, fun h => h.elim False.elim (fun p => p)⟩
  | some a =>
    cases y with
    | none => exact ⟨Or.inl, fun h => h.elim id False.elim⟩
    | some b =>
      rw [earlier]
      by_cases h : a ≤ b
      · rw [if_pos h]
        exact ⟨Or.inl, fun e => e.elim id (Int.le_trans h)⟩
      · rw [if_neg h]
        exact ⟨Or.inr, fun e => e.elim (Int.le_trans (Int.le_of_lt (Int.lt_of_not_ge h))) id⟩

theorem scan (xs : List Work) (h : now ≤ t) :
    byTime t (next now xs) ↔ available xs t := by
  induction xs with
  | nil =>
    constructor
    · exact False.elim
    · rintro ⟨_, h, _⟩
      cases h
  | cons x xs ih =>
    rw [next,combine,one x h,ih]
    constructor
    · rintro (hx | ⟨z,hz,ok⟩)
      · exact ⟨x,.head _,hx⟩
      · exact ⟨z,.tail _ hz,ok⟩
    · rintro ⟨z,hz,ok⟩
      cases hz with
      | head => exact Or.inl ok
      | tail _ m => exact Or.inr ⟨z,m,ok⟩

theorem correct (xs : List Work) (w : Advice) (observed : advise now xs = w) :
    Correct now xs w := by
  subst w
  unfold advise
  cases e : next now xs with
  | none =>
    intro t h found
    have p := (scan xs h).mpr found
    rw [e] at p
    exact p
  | some d =>
    change Correct now xs (if d ≤ now then .ready else .later d)
    by_cases h : d ≤ now
    · rw [if_pos h]
      apply (scan xs (Int.le_refl now)).mp
      rw [e]
      exact h
    · rw [if_neg h]
      have later := Int.lt_of_not_ge h
      refine ⟨later, ?_, ?_⟩
      · apply (scan xs (Int.le_of_lt later)).mp
        rw [e]
        exact Int.le_refl d
      · intro t ht early found
        have p := (scan xs ht).mpr found
        rw [e] at p
        exact Int.not_le_of_gt early p

#print axioms one
#print axioms combine
#print axioms scan
#print axioms correct
end Gamma.Wake
