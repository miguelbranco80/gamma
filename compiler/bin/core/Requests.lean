-- The concrete live list can be arbitrarily long. Keep only the first
-- w entries and one conservative truth value per chosen row predicate.
-- The row type can contain many fields. All projections use one index.
namespace Gamma.Requests

variable {α : Type} {P : α → Prop} {w : Nat} {xs : List α}
  {cell : Nat → α} {good : Prop}

structure Represents (P : α → Prop) (w : Nat) (xs : List α)
    (cell : Nat → α) (good : Prop) : Prop where
  visible (i : Nat) (live : i < xs.length) (stored : i < w) : cell i = xs[i]
  every : good → ∀ x ∈ xs, P x

def read (w : Nat) (cell : Nat → α) (unknown : α) (i : Nat) : α :=
  if i < w then cell i else unknown

theorem empty : Represents P w [] cell True := by
  constructor
  · intro i hi
    exact False.elim (Nat.not_lt_zero i hi)
  · intro _ x hx
    contradiction

-- A real choice always has a symbolic representative. In particular,
-- the unknown branch must allow every row beyond the retained prefix.
theorem select (r : Represents P w xs cell good) (i : Nat) (live : i < xs.length) :
    ∃ u, read w cell u i = xs[i] ∧ (good → P (read w cell u i)) := by
  have same : read w cell xs[i] i = xs[i] := by
    unfold read
    split
    · exact r.visible i live ‹i < w›
    · rfl
  refine ⟨xs[i], same, ?_⟩
  rw [same]
  exact fun ok => r.every ok _ (List.getElem_mem live)

-- Direct induction keeps the proof constructive and handles every
-- possible position, including the two ends of the list.
private theorem eraseCell (xs : List α) (i j : Nat) :
    (xs.eraseIdx i)[j]? = xs[if i ≤ j then j+1 else j]? := by
  induction xs generalizing i j with
  | nil => rfl
  | cons x tail ih =>
    cases i with
    | zero =>
      rw [if_pos (Nat.zero_le j)]
      rfl
    | succ i =>
      cases j with
      | zero => rfl
      | succ j =>
        simp only [List.eraseIdx_cons_succ, List.getElem?_cons_succ, Nat.succ_le_succ_iff]
        rw [ih]
        split <;> rfl

-- Erase exactly the chosen row. At most one new row becomes visible.
theorem retire (r : Represents P w xs cell good) (i : Nat) (live : i < xs.length) :
    ∃ u, Represents P w (xs.eraseIdx i)
      (fun j => if i ≤ j then read w cell u (j+1) else cell j) good := by
  refine ⟨xs[w]?.getD (cell w), ?_, ?_⟩
  · intro j hj saved
    have bound := List.length_eraseIdx_of_lt live
    have next : j+1 < xs.length := by omega
    apply Option.some.inj
    rw [← List.getElem?_eq_getElem hj, eraseCell]
    split
    · rw [List.getElem?_eq_getElem next]
      apply congrArg some
      unfold read
      split
      · exact r.visible (j+1) next ‹j + 1 < w›
      · have eq : w = j+1 := by omega
        subst w
        rw [List.getElem?_eq_getElem next]
        rfl
    · have prev : j < xs.length := by omega
      rw [List.getElem?_eq_getElem prev, r.visible j prev saved]
  · intro ok x hx
    exact r.every ok x (List.mem_of_mem_eraseIdx hx)

-- Append a request. The new flag can be weaker if a field is missing.
theorem issue (r : Represents P w xs cell good) (x : α) (flag : Prop)
    (honest : flag → good ∧ P x) :
    Represents P w (xs ++ [x]) (fun j => if j = xs.length then x else cell j) flag := by
  constructor
  · intro j hj saved
    dsimp
    split
    · exact (List.getElem_concat_length ‹j = xs.length› hj).symm
    · have before : j < xs.length := by
        simp only [List.length_append, List.length_cons, List.length_nil] at hj
        omega
      rw [List.getElem_append_left before]
      exact r.visible j before saved
  · intro ok y hy
    rcases List.mem_append.mp hy with h | h
    · exact r.every (honest ok).1 y h
    · have eq : y = x := List.mem_singleton.mp h
      rw [eq]
      exact (honest ok).2

#print axioms empty
#print axioms select
#print axioms retire
#print axioms issue
end Gamma.Requests
