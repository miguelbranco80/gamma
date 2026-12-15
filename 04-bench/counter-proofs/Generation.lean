-- Weak fairness rules out a suffix that is always eligible and never served.
def Weak (enabled taken : Nat → Prop) : Prop :=
  ∀ start, (∀ m, start ≤ m → enabled m ∧ ¬ taken m) → False

def PerTurn (on answer : Nat → Prop) (turn : Nat → Bool) : Prop :=
  ∀ b, Weak (fun n => on n ∧ turn n = b) (fun n => answer n ∧ turn n = b)

-- On adjacent eligible snapshots, the stamp stays fixed when no attempt
-- finished or was replaced. It must flip on a replacement without an answer.
-- A delivered answer may itself issue a replacement and change the stamp.
theorem one_bit (on answer cancel : Nat → Prop) (turn : Nat → Bool)
    (stable : ∀ n, on n → on (n+1) → ¬ (answer n ∨ cancel n) → turn (n+1) = turn n)
    (interrupt : ∀ n, on n → on (n+1) → cancel n → ¬ answer n → turn (n+1) ≠ turn n) :
    PerTurn on answer turn ↔ Weak on (fun n => answer n ∨ cancel n) := by
  constructor
  · intro both start waiting
    apply both (turn start) start
    intro m hm
    have same : turn m = turn start := by
      induction hm with
      | refl => rfl
      | @step k hk ih =>
        have w := waiting k hk
        exact (stable k w.1 (waiting (k+1) (Nat.le.step hk)).1 w.2).trans ih
    have w := waiting m hm
    exact ⟨⟨w.1, same⟩, fun a => w.2 (Or.inl a.1)⟩
  · intro retired b start waiting
    apply retired start
    intro m hm
    have here := waiting m hm
    have next := waiting (m+1) (Nat.le.step hm)
    have missed : ¬ answer m := fun a => here.2 ⟨a, here.1.2⟩
    refine ⟨here.1.1, ?_⟩
    intro h
    cases h with
    | inl a => exact missed a
    | inr c => exact interrupt m here.1.1 next.1.1 c missed (next.1.2.trans here.1.2.symm)

#print axioms one_bit

-- Both side conditions matter. In each example a request is eligible
-- forever and never answered.
def yes (_ : Nat) := True
def no (_ : Nat) := False

theorem missed_replacements :
    Weak yes (fun n => no n ∨ yes n) ∧ ¬ PerTurn yes no (fun _ => false) := by
  constructor
  · intro start wait
    exact (wait start (Nat.le_refl _)).2 (Or.inr True.intro)
  · intro fair
    exact fair false 0 (fun _ _ => ⟨⟨True.intro, rfl⟩, fun h => h.1⟩)

def toggling : Nat → Bool
  | 0 => false
  | n + 1 => !(toggling n)

theorem spurious_replacements :
    PerTurn yes no toggling ∧ ¬ Weak yes (fun n => no n ∨ no n) := by
  constructor
  · intro b start wait
    have here := (wait start (Nat.le_refl _)).1.2
    have next := (wait (start+1) (Nat.le_succ _)).1.2
    have bad : (!b) = b := by
      change (!toggling start) = b at next
      rw [here] at next
      exact next
    cases b <;> contradiction
  · intro fair
    exact fair 0 (fun _ _ => ⟨True.intro, fun h => Or.elim h id id⟩)

#print axioms missed_replacements
#print axioms spurious_replacements
