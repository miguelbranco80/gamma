-- Project one immutable (instance, attempt, operation). The first
-- generation is zero before claim. A retirement retains both the row
-- generation and the one carried by the accepted reply.
namespace Gamma.Outbox

inductive Row where
  | pending (gen : Nat)
  | active (gen : Nat) (called : Bool)
  | retired (gen : Nat) (reply : Option Nat)

inductive Move (readOnly : Bool) : Row → Row → Prop where
  | claim {g} : Move readOnly (.pending g) (.active (g+1) false)
  | invoke {g} : Move readOnly (.active g false) (.active g true)
  | reset {g b} : readOnly = true → Move readOnly (.active g b) (.pending g)
  | settle {g b} : Move readOnly (.active g b) (.retired g (some g))
  | cancelPending {g} : Move readOnly (.pending g) (.retired g none)
  | cancelActive {g b} : Move readOnly (.active g b) (.retired g none)

variable {m : Bool} {s t : Row} {g k n : Nat} {answer : Option Nat}

private def fresh (g : Nat) : Row → Prop
  | .pending j | .retired j none => g ≤ j
  | .active j _ => g < j
  | .retired j (some r) => g < r ∧ j = r

-- After a reset to pending g, no delayed answer from any generation
-- up to and including g can retire the request. Allow arbitrary
-- intervening claims, losses, atomic groups and rollbacks.
theorem excludesOld (h : Path (Atomic (Move m)) (.pending g) (.retired k (some n))) :
    g < n ∧ k = n := by
  have start : fresh g (.pending g) := Nat.le_refl g
  refine invariant (fresh g) start ?_ h
  intro a b prev step
  cases step with
  | claim => exact Nat.succ_le_succ prev
  | invoke | cancelPending => exact prev
  | reset _ | cancelActive => exact Nat.le_of_lt prev
  | settle => exact ⟨prev, rfl⟩

theorem final (h : Path (Atomic (Move m)) (.retired g answer) t) :
    t = .retired g answer := by
  apply invariant (· = .retired g answer) rfl _ h
  intro a b prev step
  subst a
  cases step

-- Retain every intermediate observation in the theorem statement.
inductive Log (m : Bool) : Row → List Row → Row → Prop where
  | done {a} : Log m a [] a
  | more {a b t xs} : Move m a b → Log m b xs t → Log m a (b::xs) t

variable {xs : List Row}

theorem path (h : Log m s xs t) : Path (Atomic (Move m)) s t := by
  induction h with
  | done => exact .empty _
  | more e _ ih => exact Path.join (.push (.empty _) (.commit (.push (.empty _) e))) ih

-- Recover the coarser worker accounting. Dropping an unused
-- reservation when its row leaves active models the skip branch.
def counts (m : Bool) (c : Nat) : Row → Prop
  | .pending _ => Worker.Run m 1 1 0 0 0 c
  | .active _ false => Worker.Run m 1 0 1 1 0 c
  | .active _ true => Worker.Run m 1 0 1 0 0 c
  | .retired _ none => Worker.Run m 1 0 0 0 0 c
  | .retired _ (some _) => Worker.Run m 1 0 0 0 1 c

def calls : List Row → Nat
  | [] => 0
  | .active _ true :: tail => calls tail + 1
  | _ :: tail => calls tail

private theorem release {b : Bool} (h : counts m n (.active g b)) :
    Worker.Run m 1 0 1 0 0 n := by
  cases b with
  | false => exact .skip h
  | true => exact h

theorem simulation (h : Log m s xs t) (start : counts m n s) :
    counts m (n + calls xs) t := by
  induction h generalizing n with
  | done => exact start
  | more step _ ih =>
    cases step with
    | claim => exact ih (n:=n) (.claim start)
    | invoke =>
      rw [calls, Nat.add_succ, ← Nat.succ_add]
      exact ih (n:=n+1) (.invoke start)
    | reset ro => exact ih (n:=n) (.reset ro (release start))
    | settle => exact ih (n:=n) (.settle (release start))
    | cancelPending => exact ih (n:=n) (.cancelPending start)
    | cancelActive => exact ih (n:=n) (.cancelClaim (release start))

theorem write (h : Log false (.pending 0) xs t) : calls xs ≤ 1 := by
  have r := simulation h (n:=0) (.issue .start)
  rw [Nat.zero_add] at r
  cases t with
  | pending => exact Worker.direct r (Nat.le_refl 1)
  | active _ b => cases b <;> exact Worker.direct r (Nat.le_refl 1)
  | retired _ a => cases a <;> exact Worker.direct r (Nat.le_refl 1)

#print axioms excludesOld
#print axioms final
#print axioms path
#print axioms simulation
#print axioms write
end Gamma.Outbox
