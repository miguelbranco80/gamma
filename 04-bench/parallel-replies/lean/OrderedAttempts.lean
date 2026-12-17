/- Ordered writes.  A slot k here is __Slot(k+1) in the generated model.
   Identities are ghost issuance tickets, independent of bodies or handles.
   Only successful reply steps and stuttering are represented. -/
set_option autoImplicit false

namespace OrderedAttempts

inductive Slot (x : Nat) : List Nat → Nat → Prop
  | first {q} : Slot x (x :: q) 0
  | later {y q i} : Slot x q i → Slot x (y :: q) (i + 1)

def Live (x : Nat) (q : List Nat) := ∃ i, Slot x q i

variable {x y i j : Nat} {q : List Nat}

theorem Slot.extend (a : Slot x q i) (more : List Nat) : Slot x (q ++ more) i := by
  induction a with
  | first => exact .first
  | later _ ih => exact .later ih

theorem Live.after (a : Live x q) (older : List Nat) : Live x (older ++ q) := by
  induction older with
  | nil => exact a
  | cons _ _ ih =>
    obtain ⟨_, p⟩ := ih
    exact ⟨_, .later p⟩

theorem Live.split {more} (a : Live x (q ++ more)) : Live x q ∨ Live x more := by
  induction q with
  | nil => exact .inr a
  | cons y q ih =>
    obtain ⟨i, p⟩ := a
    change Slot x (y :: (q ++ more)) i at p
    cases p with
    | first => exact .inl ⟨_, .first⟩
    | later b =>
      rcases ih ⟨_, b⟩ with ⟨_, c⟩ | h
      · exact .inl ⟨_, .later c⟩
      · exact .inr h

/-- The marked position after a stay, before appending. Equal positions
    settle the mark. A younger removal preserves it. An older one shifts it. -/
theorem watch (pick : Slot y q i) (mark : Slot x q j) :
    (i = j ∧ x = y) ∨ (j < i ∧ Slot x (q.eraseIdx i) j) ∨
    (i < j ∧ ∃ k, j = k + 1 ∧ Slot x (q.eraseIdx i) k) := by
  induction pick generalizing j with
  | first =>
    cases mark with
    | first => exact .inl ⟨rfl, rfl⟩
    | later a => exact .inr (.inr ⟨Nat.zero_lt_succ _, _, rfl, a⟩)
  | later _ ih =>
    cases mark with
    | first => exact .inr (.inl ⟨Nat.zero_lt_succ _, .first⟩)
    | later a =>
      rcases ih a with ⟨rfl, eq⟩ | ⟨lt, b⟩ | ⟨lt, k, rfl, b⟩
      · exact .inl ⟨rfl, eq⟩
      · exact .inr (.inl ⟨Nat.succ_lt_succ lt, .later b⟩)
      · exact .inr (.inr ⟨Nat.succ_lt_succ lt, k+1, rfl, .later b⟩)

private theorem survivor (pick : Slot y q i) (a : Live x (q.eraseIdx i)) :
    ∃ k, Slot x q k ∧ k ≠ i := by
  induction pick with
  | first =>
    obtain ⟨_, b⟩ := a
    exact ⟨_, .later b, fun e => nomatch e⟩
  | @later z tail k p ih =>
    obtain ⟨n, b⟩ := a
    change Slot x (z :: tail.eraseIdx k) n at b
    cases b with
    | first => exact ⟨_, .first, fun e => nomatch e⟩
    | later c =>
      obtain ⟨_, d, ne⟩ := ih ⟨_, c⟩
      exact ⟨_, .later d, fun eq => ne (Nat.succ.inj eq)⟩

structure State where
  tag : Nat
  queue : List Nat

inductive Action
  | stutter
  | stay (slot chosen : Nat) (adds : List Nat)
  | enter (slot chosen : Nat) (adds : List Nat)

def Action.added : Action → List Nat
  | .stutter => []
  | .stay _ _ xs | .enter _ _ xs => xs

def Service : Action → Prop
  | .stutter => False
  | .stay k _ _ => k = 0
  | .enter .. => True

inductive Exit (x : Nat) : Action → Prop
  | settled {k adds} : Exit x (.stay k x adds)
  | settledOnEntry {k adds} : Exit x (.enter k x adds)
  | cancelled {k other adds} : x ≠ other → Exit x (.enter k other adds)

/-- This permits arbitrary finite batches. The compiler's one-send limit
    on stays and four-slot capacity are unnecessary for this lemma. -/
inductive Step : State → Action → State → Prop
  | idle {s} : Step s .stutter s
  | stay {tag x q i adds} (pick : Slot x q i) :
      Step ⟨tag, q⟩ (.stay i x adds) ⟨tag, q.eraseIdx i ++ adds⟩
  | enter {tag dest x q i adds} (pick : Slot x q i) :
      Step ⟨tag, q⟩ (.enter i x adds) ⟨dest, adds⟩

variable {s s' : State} {a : Action}

theorem Step.track (step : Step s a s') (mark : Slot x s.queue j) :
    Exit x a ∨ ∃ k, Slot x s'.queue k ∧ k ≤ j ∧ (Service a → k < j) := by
  cases step with
  | idle => exact .inr ⟨j, mark, Nat.le_refl _, fun no => no.elim⟩
  | stay pick =>
    rcases watch pick mark with ⟨_, rfl⟩ | ⟨lt, b⟩ | ⟨_, k, rfl, b⟩
    · exact .inl .settled
    · exact .inr ⟨_, b.extend _, Nat.le_refl _,
        fun eq => False.elim (Nat.not_lt_zero _ (eq ▸ lt))⟩
    · exact .inr ⟨_, b.extend _, Nat.le_succ _, fun _ => Nat.lt_succ_self _⟩
  | @enter _ _ y _ _ _ _ =>
    by_cases eq : x = y
    · subst y
      exact .inl .settledOnEntry
    · exact .inl (.cancelled eq)

theorem Step.head (step : Step s a s') (mark : Slot x s.queue 0) :
    Service a ∨ (s'.tag = s.tag ∧ Slot x s'.queue 0) := by
  cases step with
  | idle => exact .inr ⟨rfl, mark⟩
  | enter _ => exact .inl trivial
  | stay pick =>
    cases pick with
    | first => exact .inl rfl
    | later _ =>
      cases mark
      exact .inr ⟨rfl, .first⟩

def Unique (q : List Nat) := ∀ ⦃x i j⦄, Slot x q i → Slot x q j → i = j

theorem Step.source (step : Step s a s') (one : Unique s.queue) (b : Live x s'.queue) :
    Live x a.added ∨ (Live x s.queue ∧ ¬ Exit x a) := by
  cases step with
  | idle => exact .inr ⟨b, fun e => nomatch e⟩
  | enter _ => exact .inl b
  | stay pick =>
    rcases b.split with old | new
    · obtain ⟨k, c, ne⟩ := survivor pick old
      refine .inr ⟨⟨_, c⟩, ?_⟩
      intro out
      cases out
      exact ne (one c pick)
    · exact .inl new

theorem Step.born (step : Step s a s') (b : Live x a.added) : Live x s'.queue := by
  cases step with
  | idle =>
    obtain ⟨_, p⟩ := b
    cases p
  | enter _ => exact b
  | stay _ => exact b.after _

/-- No simultaneous aliasing and no reissue of a past live ticket.
    In particular a same-body retry has a new ticket. -/
structure Run where
  state : Nat → State
  act : Nat → Action
  step : ∀ t, Step (state t) (act t) (state (t+1))
  unique : ∀ t, Unique (state t).queue
  fresh : ∀ ⦃t u x⦄, t ≤ u → Live x (state t).queue → ¬ Live x (act u).added

namespace Run
variable (r : Run) {t u : Nat}

def Pending (x t : Nat) := Live x (r.state t).queue

def Issued (x : Nat) : Nat → Prop
  | 0 => r.Pending x 0
  | n + 1 => Live x (r.act n).added

def Retired (x u : Nat) := r.Pending x u ∧ Exit x (r.act u)
def EventuallyRetired (x t : Nat) := ∃ u, t ≤ u ∧ r.Retired x u
def EveryAttempt := ∀ t x, r.Issued x t → r.EventuallyRetired x t

theorem issued_live (b : r.Issued x t) : r.Pending x t := by
  cases t with
  | zero => exact b
  | succ n => exact (r.step n).born b

theorem never_reissued (b : r.Issued x t) (lt : t < u) : ¬ r.Issued x u := by
  cases u with
  | zero => exact (Nat.not_lt_zero _ lt).elim
  | succ n => exact r.fresh (Nat.le_of_lt_succ lt) (r.issued_live b)

theorem origin (p : r.Pending x t) : ∃ b, b ≤ t ∧ r.Issued x b := by
  induction t with
  | zero => exact ⟨0, Nat.le_refl _, p⟩
  | succ n ih =>
    rcases (r.step n).source (r.unique n) p with new | ⟨old, _⟩
    · exact ⟨_, Nat.le_refl _, new⟩
    · obtain ⟨b, le, birth⟩ := ih old
      exact ⟨b, Nat.le.step le, birth⟩

theorem gone (out : r.Retired x t) (lt : t < u) : ¬ r.Pending x u := by
  induction lt with
  | refl =>
    intro p
    rcases (r.step t).source (r.unique t) p with new | ⟨_, no⟩
    · exact r.fresh (Nat.le_refl _) out.1 new
    · exact no out.2
  | @step n le ih =>
    intro p
    rcases (r.step n).source (r.unique n) p with new | ⟨old, _⟩
    · exact r.fresh (Nat.le_of_lt le) out.1 new
    · exact ih old

theorem pending_retires (all : r.EveryAttempt) (p : r.Pending x t) : r.EventuallyRetired x t := by
  obtain ⟨b, _, birth⟩ := r.origin p
  obtain ⟨u, _, out⟩ := all b x birth
  exact ⟨u, Nat.le_of_not_lt (fun lt => r.gone out lt p), out⟩

def Active (t : Nat) := (r.state t).queue ≠ []
def Due (t : Nat) := ∃ u, t ≤ u ∧ Service (r.act u)
def HeadProgress := ∀ t, r.Active t → r.Due t

/-- On every suffix the action becomes disabled or is taken. -/
def WeakFair (enabled taken : Nat → Prop) :=
  ∀ t, ∃ u, t ≤ u ∧ (¬ enabled u ∨ taken u)

def Single := WeakFair r.Active (fun u => Service (r.act u))

/-- The compiler groups the actions by source tag. A nonempty queue
    enables a head reply. A service action must be visible as a step. -/
def Fair := ∀ tag, WeakFair
    (fun u => (r.state u).tag = tag ∧ r.Active u)
    (fun u => (r.state u).tag = tag ∧ Service (r.act u))

private theorem nonempty (a : Slot x q i) : q ≠ [] := by
  intro e
  subst q
  cases a

private theorem front (h : r.Active t) : ∃ x, Slot x (r.state t).queue 0 := by
  cases eq : (r.state t).queue with
  | nil => exact (h eq).elim
  | cons x _ => exact ⟨x, .first⟩

private theorem head_until (m : Slot x (r.state t).queue 0) (le : t ≤ u) :
    r.Due t ∨ ((r.state u).tag = (r.state t).tag ∧ Slot x (r.state u).queue 0) := by
  induction le with
  | refl => exact .inr ⟨rfl, m⟩
  | @step n before ih =>
    rcases ih with due | ⟨tag, old⟩
    · exact .inl due
    rcases (r.step n).head old with serve | ⟨same, new⟩
    · exact .inl ⟨n, before, serve⟩
    · exact .inr ⟨same.trans tag, new⟩

theorem fair_iff_head : r.Fair ↔ r.HeadProgress := by
  constructor
  · intro wf t active
    obtain ⟨_, mark⟩ := r.front active
    obtain ⟨u, le, h⟩ := wf (r.state t).tag t
    rcases h with disabled | ⟨_, step⟩
    · rcases r.head_until mark le with due | ⟨tag, live⟩
      · exact due
      · exact (disabled ⟨tag, nonempty live⟩).elim
    · exact ⟨u, le, step⟩
  · intro progress tag t
    by_cases empty : (r.state t).queue = []
    · exact ⟨t, Nat.le_refl _, .inl (fun h => h.2 empty)⟩
    obtain ⟨u, le, step⟩ := progress t empty
    by_cases same : (r.state u).tag = tag
    · exact ⟨u, le, .inr ⟨same, step⟩⟩
    · exact ⟨u, le, .inl (fun h => same h.1)⟩

theorem single_iff_fair : r.Single ↔ r.Fair := by
  constructor
  · intro single tag t
    obtain ⟨u, le, h⟩ := single t
    rcases h with off | serve
    · exact ⟨u, le, .inl (fun p => off p.2)⟩
    by_cases same : (r.state u).tag = tag
    · exact ⟨u, le, .inr ⟨same, serve⟩⟩
    · exact ⟨u, le, .inl (fun p => same p.1)⟩
  · intro fair t
    by_cases empty : (r.state t).queue = []
    · exact ⟨t, Nat.le_refl _, .inl (fun p => p empty)⟩
    obtain ⟨u, le, serve⟩ := r.fair_iff_head.mp fair t empty
    exact ⟨u, le, .inr serve⟩

private theorem through (m : Slot x (r.state t).queue j) (le : t ≤ u) :
    r.EventuallyRetired x t ∨ ∃ k, k ≤ j ∧ Slot x (r.state u).queue k := by
  induction le with
  | refl => exact .inr ⟨j, Nat.le_refl _, m⟩
  | @step n before ih =>
    rcases ih with done | ⟨_, bound, old⟩
    · exact .inl done
    rcases (r.step n).track old with out | ⟨k, new, weak, _⟩
    · exact .inl ⟨n, before, ⟨_, old⟩, out⟩
    · exact .inr ⟨k, Nat.le_trans weak bound, new⟩

/-- One future service either discharges this attempt or decreases
    the number of older siblings, regardless of intervening replies. -/
theorem advance (m : Slot x (r.state t).queue j) (due : r.Due t) :
    r.EventuallyRetired x t ∨ ∃ v, t < v ∧ ∃ k, k < j ∧ Slot x (r.state v).queue k := by
  obtain ⟨u, le, serve⟩ := due
  rcases r.through m le with done | ⟨_, bound, old⟩
  · exact .inl done
  rcases (r.step u).track old with out | ⟨k, new, _, strict⟩
  · exact .inl ⟨u, le, ⟨_, old⟩, out⟩
  · exact .inr ⟨u+1, Nat.succ_le_succ le, k, Nat.lt_of_lt_of_le (strict serve) bound, new⟩

theorem head_iff_every : r.HeadProgress ↔ r.EveryAttempt := by
  constructor
  · intro head t x issued
    obtain ⟨j, mark⟩ := r.issued_live issued
    clear issued
    induction j using Nat.strongRecOn generalizing t with
    | ind j ih =>
      rcases r.advance mark (head t (nonempty mark)) with done | ⟨v, tv, k, lt, new⟩
      · exact done
      obtain ⟨w, vw, out⟩ := ih k lt v new
      exact ⟨w, Nat.le_trans (Nat.le_of_lt tv) vw, out⟩
  · intro all t active
    obtain ⟨x, m⟩ := r.front active
    obtain ⟨u, tu, out⟩ := r.pending_retires all (x := x) ⟨0, m⟩
    rcases r.head_until m (Nat.le.step tu) with due | ⟨_, still⟩
    · exact due
    · exact (r.gone out (Nat.lt_succ_self _) ⟨_, still⟩).elim

theorem fair_iff_every : r.Fair ↔ r.EveryAttempt :=
  r.fair_iff_head.trans r.head_iff_every

def Retained (x t : Nat) := ∀ u, t ≤ u → r.Pending x u

theorem quiet_retains (active : r.Active t) (quiet : ¬ r.Due t) :
    ∃ x, ∀ u, t ≤ u → (r.state u).tag = (r.state t).tag ∧ Slot x (r.state u).queue 0 := by
  obtain ⟨x, m⟩ := r.front active
  refine ⟨x, ?_⟩
  intro u le
  exact (r.head_until m le).resolve_left quiet

/-- Extracting a last-service cutoff from an arbitrary infinite stream
    uses an explicit temporal case split. The positive equivalence above
    and the converse construction from a quiet suffix need no such split. -/
theorem retained_suffix (split : ∀ n, r.Due n ∨ ¬ r.Due n) (kept : r.Retained x t) :
    ∃ b, t ≤ b ∧ ¬ r.Due b := by
  obtain ⟨j, m⟩ := kept t (Nat.le_refl _)
  induction j using Nat.strongRecOn generalizing t with
  | ind j ih =>
    rcases split t with due | quiet
    · rcases r.advance m due with ⟨u, tu, out⟩ | ⟨v, tv, k, lt, new⟩
      · exact (r.gone out (Nat.lt_succ_self _) (kept (u+1) (Nat.le.step tu))).elim
      have le := Nat.le_of_lt tv
      obtain ⟨b, vb, quiet⟩ := ih k lt (t := v) (fun w vw => kept w (Nat.le_trans le vw)) new
      exact ⟨b, Nat.le_trans le vb, quiet⟩
    · exact ⟨t, Nat.le_refl _, quiet⟩

theorem retained_iff (split : ∀ n, r.Due n ∨ ¬ r.Due n) :
    (∃ x t, r.Retained x t) ↔ (∃ t, r.Active t ∧ ¬ r.Due t) := by
  constructor
  · rintro ⟨_, _, kept⟩
    obtain ⟨b, le, quiet⟩ := r.retained_suffix split kept
    obtain ⟨_, mark⟩ := kept b le
    exact ⟨b, nonempty mark, quiet⟩
  · rintro ⟨t, active, quiet⟩
    obtain ⟨x, head⟩ := r.quiet_retains active quiet
    exact ⟨x, t, fun u le => ⟨0, (head u le).2⟩⟩

theorem fair_iff_no_retention (split : ∀ n, r.Due n ∨ ¬ r.Due n) :
    r.Fair ↔ ¬ ∃ x t, r.Retained x t := by
  constructor
  · intro wf stuck
    obtain ⟨t, active, quiet⟩ := (r.retained_iff split).mp stuck
    exact quiet (r.fair_iff_head.mp wf t active)
  · intro free
    apply r.fair_iff_head.mpr
    intro t active
    exact (split t).resolve_right fun quiet =>
      free ((r.retained_iff split).mpr ⟨t, active, quiet⟩)

private theorem scan (start bound : Nat) :
    r.Due start ∨ ∀ u, start ≤ u → u < bound → ¬ Service (r.act u) := by
  induction bound with
  | zero => exact .inr fun u _ lt => (Nat.not_lt_zero u lt).elim
  | succ n ih =>
    rcases ih with found | none
    · exact .inl found
    have check : Service (r.act n) ∨ ¬ Service (r.act n) := by
      cases r.act n with
      | stutter => exact .inr id
      | enter => exact .inl trivial
      | stay i _ _ => exact Decidable.em (i = 0)
    rcases Nat.lt_or_ge n start with before | le
    · exact .inr fun u su un =>
        (Nat.not_le_of_gt before (Nat.le_trans su (Nat.le_of_lt_succ un))).elim
    rcases check with serve | no
    · exact .inl ⟨n, le, serve⟩
    right
    intro u su un
    rcases Nat.lt_or_eq_of_le (Nat.le_of_lt_succ un) with lt | rfl
    · exact none u su lt
    · exact no

private theorem unwind {b p n : Nat} (h : b + p ≤ n) : ∃ v, b ≤ v ∧ n = v + p := by
  induction h with
  | refl => exact ⟨b, Nat.le_refl _, rfl⟩
  | step _ ih =>
    obtain ⟨v, le, rfl⟩ := ih
    exact ⟨v+1, Nat.le.step le, (Nat.succ_add v p).symm⟩

/-- A finite stem and repeating service labels suffice to supply the split
    above. Fresh ids need never repeat, even in a TLC loop. -/
theorem lasso_split {stem p : Nat} (pos : 0 < p)
    (loop : ∀ n, stem ≤ n → (Service (r.act (n+p)) ↔ Service (r.act n))) :
    ∀ t, r.Due t ∨ ¬ r.Due t := by
  intro t
  rcases r.scan t (t + stem + p) with found | none
  · exact .inl found
  right
  rintro ⟨u, tu, serve⟩
  induction u using Nat.strongRecOn with
  | ind u ih =>
    rcases Nat.lt_or_ge u (t + stem + p) with lt | ge
    · exact none u tu lt serve
    obtain ⟨v, le, rfl⟩ := unwind ge
    have tv := Nat.le_trans (Nat.le_add_right _ _) le
    have sv := Nat.le_trans (Nat.le_add_left _ _) le
    exact ih v (Nat.lt_add_of_pos_right pos) tv ((loop v sv).mp serve)

#print axioms watch
#print axioms never_reissued
#print axioms gone
#print axioms single_iff_fair
#print axioms fair_iff_head
#print axioms fair_iff_every
#print axioms retained_iff
#print axioms fair_iff_no_retention
#print axioms lasso_split

end Run
end OrderedAttempts
