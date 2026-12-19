-- Safety for an abstract transactional store. The implementation must
-- justify each boundary. A failed transaction exposes the original state.
namespace Gamma

inductive Path {S : Type} (R : S → S → Prop) : S → S → Prop where
  | empty (s) : Path R s s
  | push {a b c} : Path R a b → R b c → Path R a c

inductive Atomic {S : Type} (R : S → S → Prop) : S → S → Prop where
  | commit {a b} : Path R a b → Atomic R a b
  | rollback (a) : Atomic R a a

variable {S : Type} {R : S → S → Prop} {a b c : S}

theorem Path.join (left : Path R a b) (right : Path R b c) : Path R a c := by
  induction right with
  | empty => exact left
  | push _ step ih => exact .push ih step

theorem flatten (history : Path (Atomic R) a b) : Path R a b := by
  induction history with
  | empty => exact .empty _
  | push _ txn ih =>
    cases txn with
    | commit steps => exact ih.join steps
    | rollback => exact ih

theorem invariant (holds : S → Prop) (init : holds a)
    (step : ∀ x y, holds x → R x y → holds y)
    (history : Path (Atomic R) a b) : holds b := by
  have run := flatten history
  clear history
  induction run with
  | empty => exact init
  | push _ e ih => exact step _ _ ih e

namespace Queue

-- Id is the whole durable route. Payload equality never identifies a route.
structure Ticket (Id Subject : Type) where
  route : Id
  subject : Subject

structure Answer (Id Subject Receipt : Type) where
  ticket : Ticket Id Subject
  recorded : Receipt
  resumed : Id
  delivered : Receipt

structure Store (Id Subject Receipt : Type) where
  admitted : List (Ticket Id Subject)
  waiting : List (Ticket Id Subject)
  active : List (Ticket Id Subject)
  published : List (Answer Id Subject Receipt)

variable {Id Subject Receipt : Type}
abbrev Rule (I A B : Type) := Ticket I A → B → Prop

def initial : Store Id Subject Receipt := ⟨[], [], [], []⟩

inductive Step (cap : Nat) (accept : Rule Id Subject Receipt) :
    Store Id Subject Receipt → Store Id Subject Receipt → Prop where
  | enqueue (s t) (fresh : t.route ∉ s.admitted.map Ticket.route) :
      Step cap accept s { s with admitted := s.admitted ++ [t], waiting := s.waiting ++ [t] }
  | flush (s n) (idle : s.active = []) (size : n ≤ cap) :
      Step cap accept s { s with active := s.waiting.take n }
  | publish (s p tail) (head : s.active = p.ticket :: tail)
      (checked : accept p.ticket p.recorded) (who : p.resumed = p.ticket.route)
      (what : p.delivered = p.recorded) :
      Step cap accept s { s with active := tail, waiting := s.waiting.tail,
                                   published := s.published ++ [p] }

structure Sound (cap : Nat) (accept : Rule Id Subject Receipt) (s : Store Id Subject Receipt) : Prop where
  balance : s.admitted = s.published.map Answer.ticket ++ s.waiting
  unique : (s.admitted.map Ticket.route).Nodup
  front : s.active <+: s.waiting
  bound : s.active.length ≤ cap
  replies : ∀ p ∈ s.published,
    accept p.ticket p.recorded ∧ p.resumed = p.ticket.route ∧ p.delivered = p.recorded

variable {cap : Nat} {accept : Rule Id Subject Receipt} {s : Store Id Subject Receipt}

theorem preserve (s y : Store Id Subject Receipt) (ok : Sound cap accept s)
    (step : Step cap accept s y) : Sound cap accept y := by
  cases step with
  | enqueue t fresh =>
    refine ⟨?_, ?_, ok.front.trans (List.prefix_append _ _), ok.bound, ok.replies⟩
    · change s.admitted ++ [t] = _ ++ (s.waiting ++ [t])
      rw [ok.balance, List.append_assoc]
    · change ((s.admitted ++ [t]).map Ticket.route).Nodup
      rw [List.map_append]
      refine List.nodup_append.mpr ⟨ok.unique, by simp, ?_⟩
      intro i found j one eq
      simp only [List.map_cons, List.map_nil, List.mem_singleton] at one
      exact fresh ((eq.trans one) ▸ found)
  | flush n _ size =>
    exact ⟨ok.balance, ok.unique, List.take_prefix _ _, Nat.le_trans (List.length_take_le _ _) size, ok.replies⟩
  | publish p tail head checked who what =>
    obtain ⟨rest, eq⟩ := ok.front
    rw [head, List.cons_append] at eq
    refine ⟨?_, ok.unique, ?_, ?_, ?_⟩
    · change s.admitted = (s.published ++ [p]).map Answer.ticket ++ s.waiting.tail
      rw [ok.balance, ← eq, List.map_append, List.append_assoc]
      rfl
    · change tail <+: s.waiting.tail
      rw [← eq]
      exact List.prefix_append _ _
    · have h := ok.bound
      rw [head, List.length_cons] at h
      exact Nat.le_of_succ_le h
    · intro q mem
      rcases List.mem_append.mp mem with old | new
      · exact ok.replies q old
      · have e : q = p := List.mem_singleton.mp new
        exact e.symm ▸ And.intro checked ⟨who, what⟩

theorem history (run : Path (Atomic (Step cap accept)) initial s) : Sound cap accept s := by
  apply invariant (Sound cap accept) _ preserve run
  exact ⟨rfl, List.nodup_nil, List.prefix_rfl, Nat.zero_le _, by simp [initial]⟩

-- No answer is repeated and no published route is still waiting.
theorem once (run : Path (Atomic (Step cap accept)) initial s) :
    ((s.published.map Answer.resumed) ++ s.waiting.map Ticket.route).Nodup := by
  have ok := history run
  have ids := ok.unique
  rw [ok.balance, List.map_append, List.map_map] at ids
  have h : s.published.map Answer.resumed = s.published.map (Ticket.route ∘ Answer.ticket) :=
    List.map_congr_left fun p hp => (ok.replies p hp).2.1
  rw [h]
  exact ids

-- Extending a history can neither edit a published answer nor move it.
theorem stable {t : Store Id Subject Receipt}
    (run : Path (Atomic (Step cap accept)) s t) : s.published <+: t.published := by
  have path := flatten run
  clear run
  induction path with
  | empty => exact List.prefix_rfl
  | push _ step ih =>
    cases step with
    | enqueue | flush => exact ih
    | publish => exact ih.trans (List.prefix_append _ _)

end Queue

namespace Count

-- Each decision has the number of occurrences of an observed command
-- on that decision. A weight may exceed one even for a single step.
structure Edge where
  src : Nat
  dst : Nat
  weight : Nat

structure Cut where
  pc : Nat
  issued : Nat

inductive Step (edges : List Edge) : Cut → Cut → Prop where
  | take (e n) (inTable : e ∈ edges) :
      Step edges ⟨e.src, n⟩ ⟨e.dst, n + e.weight⟩

-- No rank means that the cell is outside the proposed reachable set.
-- The base and closure checks prevent excluding a reachable cell.
def valid (rank : Nat → Option Nat) (limit : Nat) (e : Edge) : Bool :=
  match rank e.src, rank e.dst with
  | none, _ => true
  | some _, none => false
  | some x, some y => decide (x + e.weight ≤ y ∧ y ≤ limit)

def Covers (rank : Nat → Option Nat) (limit : Nat) (s : Cut) : Prop :=
  ∃ n, rank s.pc = some n ∧ s.issued ≤ n ∧ n ≤ limit

theorem bound {edges : List Edge} {rank : Nat → Option Nat} {limit : Nat}
    (base : rank 0 = some 0) (check : edges.all (valid rank limit) = true)
    {s} (run : Path (Atomic (Step edges)) ⟨0,0⟩ s) : s.issued ≤ limit := by
  have one : ∀ x y, Covers rank limit x → Step edges x y → Covers rank limit y := by
    intro x y ok action
    cases action with
    | take e n inTable =>
      obtain ⟨a, h, ha, _⟩ := ok
      change rank e.src = some a at h
      have localBound := List.all_eq_true.mp check e inTable
      unfold valid at localBound
      rw [h] at localBound
      cases dst : rank e.dst with
      | none => rw [dst] at localBound; contradiction
      | some b =>
        rw [dst] at localBound
        have hb : a + e.weight ≤ b ∧ b ≤ limit := of_decide_eq_true localBound
        exact ⟨b, dst, Nat.le_trans (Nat.add_le_add_right ha _) hb.1, hb.2⟩
  have start : Covers rank limit ⟨0,0⟩ := ⟨0, base, Nat.le_refl _, Nat.zero_le _⟩
  obtain ⟨_, _, left, right⟩ := invariant (Covers rank limit) start one run
  exact Nat.le_trans left right

end Count
end Gamma
#print axioms Gamma.flatten
#print axioms Gamma.invariant
#print axioms Gamma.Queue.history
#print axioms Gamma.Queue.once
#print axioms Gamma.Queue.stable
#print axioms Gamma.Count.bound
