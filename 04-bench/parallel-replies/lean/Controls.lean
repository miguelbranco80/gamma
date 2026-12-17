import OrderedAttempts

set_option autoImplicit false

namespace OrderedAttempts

/-- The marked monitor may use any reply when a younger reply on a
    stay cannot append a replacement. -/
def NoYoungerRetry : Action → Prop
  | .stay (_+1) _ adds => adds = []
  | _ => True

private theorem smaller {x q i} (pick : Slot x q i) :
    (q.eraseIdx i ++ []).length < q.length := by
  induction pick with
  | @first tail =>
    change (tail ++ []).length < tail.length.succ
    induction tail with
    | nil => exact Nat.lt_succ_self _
    | cons _ _ ih => exact Nat.succ_lt_succ ih
  | later _ ih => exact Nat.succ_lt_succ ih

private theorem serve_or_shrink {s a z} (edge : Step s a z) (real : a ≠ .stutter)
    (shape : NoYoungerRetry a) :
    Service a ∨ (z.queue ≠ [] ∧ z.queue.length < s.queue.length) := by
  cases edge with
  | idle => exact (real rfl).elim
  | enter _ => exact .inl trivial
  | @stay _ _ _ _ adds pick =>
    cases pick with
    | first => exact .inl rfl
    | later p =>
      change adds = [] at shape
      subst adds
      exact .inr ⟨(fun e => nomatch e), smaller (.later p)⟩

namespace Run
variable (r : Run)

def AnyReply := WeakFair r.Active (fun u => r.act u ≠ .stutter)

private theorem first_reply (wf : r.AnyReply) {t} (active : r.Active t) :
    ∃ u, t ≤ u ∧ r.state u = r.state t ∧ r.act u ≠ .stutter := by
  obtain ⟨u, tu, action⟩ := wf t
  have before : (∃ n, t ≤ n ∧ r.state n = r.state t ∧ r.act n ≠ .stutter) ∨
      r.state u = r.state t := by
    clear action
    induction tu with
    | refl => exact .inr rfl
    | @step n le ih =>
      rcases ih with found | same
      · exact .inl found
      have either : ∀ {s a z}, Step s a z → a ≠ .stutter ∨ z = s := by
        intro s a z step
        cases step with
        | idle => exact .inr rfl
        | stay _ | enter _ => exact .inl fun e => nomatch e
      rcases either (r.step n) with real | idle
      · exact .inl ⟨n, le, same, real⟩
      · exact .inr (idle.trans same)
  rcases before with found | same
  · exact found
  have still : r.Active u := by
    unfold Active
    rw [same]
    exact active
  exact ⟨u, tu, same, action.resolve_left (fun off => off still)⟩

theorem any_iff_every (shape : ∀ n, NoYoungerRetry (r.act n)) :
    r.AnyReply ↔ r.EveryAttempt := by
  constructor
  · intro wf
    apply r.head_iff_every.mp
    suffices ∀ n t, (r.state t).queue.length = n → r.Active t → r.Due t from
      fun t => this _ t rfl
    intro n
    induction n using Nat.strongRecOn with
    | ind n ih =>
      intro t size active
      obtain ⟨u, tu, same, real⟩ := r.first_reply wf active
      rcases serve_or_shrink (r.step u) real (shape u) with svc | ⟨live, lt⟩
      · exact ⟨u, tu, svc⟩
      rw [same, size] at lt
      obtain ⟨v, uv, serve⟩ := ih _ lt (u+1) rfl live
      exact ⟨v, Nat.le_trans (Nat.le.step tu) uv, serve⟩
  · intro all t
    obtain ⟨u, le, act⟩ := r.single_iff_fair.mpr (r.fair_iff_every.mpr all) t
    rcases act with off | svc
    · exact ⟨u, le, .inl off⟩
    refine ⟨u, le, .inr ?_⟩
    intro e
    rw [e] at svc
    exact svc

#print axioms any_iff_every
end Run
end OrderedAttempts

namespace OrderedAttempts.Controls

private theorem pair {a b x i : Nat} (p : Slot x [a, b] i) :
    (x = a ∧ i = 0) ∨ (x = b ∧ i = 1) := by
  cases p with
  | first => exact .inl ⟨rfl, rfl⟩
  | later q =>
    cases q with
    | first => exact .inr ⟨rfl, rfl⟩
    | later r => cases r

private theorem distinct {a b : Nat} (ne : a ≠ b) : Unique [a, b] := by
  intro x i j m n
  rcases pair m with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;>
    rcases pair n with ⟨eq, rfl⟩ | ⟨eq, rfl⟩
  · rfl
  · exact (ne eq).elim
  · exact (ne eq.symm).elim
  · rfl

/-- The younger attempt replies and retries forever. -/
def younger : Run where
  state n := ⟨0, [0, n+1]⟩
  act n := .stay 1 (n+1) [n+2]
  step _ := .stay (.later .first)
  unique _ := distinct (fun e => nomatch e)
  fresh := by
    rintro t u x le ⟨_, old⟩ ⟨_, new⟩
    change Slot x [u+2] _ at new
    cases new with
    | first =>
      rcases pair old with ⟨eq, _⟩ | ⟨eq, _⟩
      · cases eq
      · exact Nat.ne_of_lt (Nat.succ_lt_succ (Nat.lt_succ_of_le le)) eq.symm
    | later bad => cases bad

/-- Counting every reply as service admits permanent starvation. -/
theorem any_reply_too_weak :
    younger.AnyReply ∧ younger.Retained 0 0 ∧
      ¬ younger.Fair ∧ ¬ younger.EveryAttempt := by
  have no : ¬ younger.Fair := by
    intro wf
    obtain ⟨_, _, svc⟩ := younger.fair_iff_head.mp wf 0 (fun e => nomatch e)
    cases svc
  exact ⟨(fun n => ⟨n, Nat.le_refl _, .inr fun e => nomatch e⟩), fun _ _ => ⟨0, .first⟩, no,
    fun all => no (younger.fair_iff_every.mpr all)⟩

private theorem range {a x} (p : Live x [a, a+1]) : a ≤ x ∧ x ≤ a+1 := by
  obtain ⟨_, m⟩ := p
  rcases pair m with ⟨rfl, _⟩ | ⟨rfl, _⟩
  · exact ⟨Nat.le_refl _, Nat.le_succ _⟩
  · exact ⟨Nat.le_succ _, Nat.le_refl _⟩

/-- A non-head reply repeatedly re-enters the same tag, cancelling the head. -/
def resetPair : Run where
  state n := ⟨0, [2*n, 2*n+1]⟩
  act n := .enter 1 (2*n+1) [2*(n+1), 2*(n+1)+1]
  step _ := .enter (.later .first)
  unique _ := distinct (Nat.ne_of_lt (Nat.lt_succ_self _))
  fresh := by
    intro t u x le old new
    have bound := Nat.succ_le_succ (Nat.mul_le_mul_left 2 le)
    have lt : x < 2*(u+1) := Nat.lt_succ_of_le (Nat.le_trans (range old).2 bound)
    exact Nat.not_le_of_gt lt (range new).1

def FirstReply : Action → Prop
  | .stutter => False
  | .stay k _ _ | .enter k _ _ => k = 0

theorem head_only_too_strong :
    resetPair.Fair ∧ resetPair.EveryAttempt ∧
      ¬ Run.WeakFair resetPair.Active (fun n => FirstReply (resetPair.act n)) := by
  have wf := resetPair.fair_iff_head.mpr (fun n _ => ⟨n, Nat.le_refl _, trivial⟩)
  refine ⟨wf, resetPair.fair_iff_every.mp wf, ?_⟩
  intro strong
  obtain ⟨_, _, off | selected⟩ := strong 0
  · exact off (fun e => nomatch e)
  · cases selected

def stopped (q : List Nat) (h : Unique q) : Run where
  state _ := ⟨0, q⟩
  act _ := .stutter
  step _ := .idle
  unique _ := h
  fresh := by
    rintro _ _ _ _ _ ⟨_, mark⟩
    cases mark

theorem stuttering (q : List Nat) (h : Unique q) : (stopped q h).Fair ↔ q = [] := by
  constructor
  · intro wf
    cases q with
    | nil => rfl
    | cons x xs =>
      obtain ⟨_, _, svc⟩ := ((stopped _ h).fair_iff_head.mp wf) 0 (fun e => nomatch e)
      exact svc.elim
  · intro empty
    exact (stopped q h).fair_iff_head.mpr fun _ active => (active empty).elim

#print axioms any_reply_too_weak
#print axioms head_only_too_strong
#print axioms stuttering

end OrderedAttempts.Controls
