-- Treat a JavaScript string as its sequence of UTF-16 code units.
-- The extractor must still establish that repeated holes use the same
-- immutable string. The algebra says nothing about admission or delivery.
import Std

namespace TextAssembly

abbrev Text := List Nat

private theorem len (a b : Text) : (a ++ b).length = a.length + b.length := by
  induction a with
  | nil => exact (Nat.zero_add _).symm
  | cons x xs ih =>
    change (xs ++ b).length.succ = xs.length.succ + b.length
    rw [ih, Nat.succ_add]

private theorem assoc (a b c : Text) : a ++ b ++ c = a ++ (b ++ c) := by
  induction a with
  | nil => rfl
  | cons x xs ih => exact congrArg (List.cons x) ih

-- Each suffix follows one copy of the variable.
def repeatWith (x : Text) : List Text → Text
  | [] => []
  | next :: rest => x ++ next ++ repeatWith x rest

private theorem width (x : Text) (parts : List Text) :
    (repeatWith x parts).length = parts.length * x.length + parts.flatten.length := by
  induction parts with
  | nil => exact (Nat.zero_mul _).symm
  | cons next rest ih =>
    rw [repeatWith, len, len, ih, List.length_cons, Nat.succ_mul, List.flatten_cons, len]
    rw [←Nat.add_assoc (x.length + next.length), Nat.add_comm (x.length + next.length),
        ←Nat.add_assoc _ x.length next.length, Nat.add_assoc _ next.length]

theorem oneInput (start first x y : Text) (rest : List Text)
    (h : start ++ repeatWith x (first :: rest) = start ++ repeatWith y (first :: rest)) :
    x = y := by
  have equal := List.append_cancel_left h
  have lengths := congrArg List.length equal
  rw [width, width] at lengths
  have same : x.length = y.length := by
    have pos : 0 < (first :: rest).length := Nat.succ_pos rest.length
    rcases Nat.lt_trichotomy x.length y.length with less | eq | more
    · have lt := Nat.mul_lt_mul_of_pos_left less pos
      exact False.elim (Nat.ne_of_lt (Nat.add_lt_add_right lt _) lengths)
    · exact eq
    · have lt := Nat.mul_lt_mul_of_pos_left more pos
      exact False.elim (Nat.ne_of_gt (Nat.add_lt_add_right lt _) lengths)
  rw [repeatWith, repeatWith, assoc, assoc] at equal
  have h' := congrArg (List.take x.length) equal
  rw [List.take_left, same, List.take_left] at h'
  exact h'

-- Moving the middle element across a delimiter always gives another
-- split. The concrete Gamma run must check whether both inputs are legal.
theorem twoInputs (start a b sep suffix : Text) (middle : Nat) :
    start ++ a ++ sep ++ ([middle] ++ sep ++ b) ++ suffix =
      start ++ (a ++ sep ++ [middle]) ++ sep ++ b ++ suffix ∧
    a ≠ a ++ sep ++ [middle] ∧ [middle] ++ sep ++ b ≠ b := by
  refine ⟨by repeat rw [assoc], ?_, ?_⟩
  · intro h
    have lengths := congrArg List.length h
    rw [len, len, Nat.add_assoc] at lengths
    exact Nat.ne_of_lt (Nat.lt_add_of_pos_right (Nat.add_pos_right _ (Nat.succ_pos 0))) lengths
  · intro h
    have lengths := congrArg List.length h
    rw [len, len] at lengths
    exact Nat.ne_of_gt (Nat.lt_add_of_pos_left (Nat.add_pos_left (Nat.succ_pos 0) _)) lengths

-- The SMT comparison uses two total functions on names of strings.
-- These definitions witness the ground equations even with empty inputs.
def afterPrefix (combined known : Text) := combined.drop known.length
def beforeSuffix (combined suffix : Text) := combined.take (combined.length - suffix.length)

theorem removePrefix (a b : Text) : afterPrefix (a ++ b) a = b := by
  induction a with
  | nil => rfl
  | cons x xs ih => exact ih

private theorem minusWidth (a b : Nat) : (a + b) - b = a := by
  induction b with
  | zero => rfl
  | succ b ih =>
    change Nat.succ (a+b) - Nat.succ b = a
    rw [Nat.succ_sub_succ, ih]

theorem removeSuffix (a b : Text) : beforeSuffix (a ++ b) b = a := by
  rw [beforeSuffix, len, minusWidth, List.take_left]

#print axioms removePrefix
#print axioms removeSuffix
#print axioms oneInput
#print axioms twoInputs
end TextAssembly
