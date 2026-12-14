-- Source waits in order. The machine stores a separate head and suffix.
structure Entry where
  caller : Nat
  operation : Nat
  posting : Nat
  deriving DecidableEq

structure Receipt where
  operation : Nat
  posting : Nat

def matchesEntry (e : Entry) (r : Receipt) : Prop :=
  e.operation = r.operation ∧ e.posting = r.posting

instance (e : Entry) (r : Receipt) : Decidable (matchesEntry e r) := by
  unfold matchesEntry
  infer_instance

def receive (xs : List Entry) (r : Receipt) : Option Entry × List Entry :=
  match xs with
  | [] => (none, [])
  | e :: rest =>
    if matchesEntry e r then (some e, rest) else (none, xs)

theorem consume (xs : List Entry) (r : Receipt) (e : Entry) (rest : List Entry)
    (h : receive xs r = (some e, rest)) :
    xs = e :: rest ∧ matchesEntry e r := by
  cases xs with
  | nil => simp [receive] at h
  | cons x tail =>
    by_cases m : matchesEntry x r
    · simp [receive, m] at h
      obtain ⟨rfl, rfl⟩ := h
      exact ⟨rfl, m⟩
    · simp [receive, m] at h

theorem retain (xs : List Entry) (r : Receipt) (rest : List Entry)
    (h : receive xs r = (none, rest)) : xs = rest := by
  cases xs with
  | nil => simpa [receive] using h
  | cons x tail =>
    by_cases m : matchesEntry x r <;> simp [receive, m] at h
    exact h

inductive Cursor where
  | idle
  | waiting (head : Entry) (pending : List Entry)

def lower : List Entry → Cursor
  | [] => .idle
  | e :: rest => .waiting e rest

def step (s : Cursor) (r : Receipt) : Option Entry × Cursor :=
  match s with
  | .idle => (none, .idle)
  | .waiting e rest =>
    if e.operation = r.operation then
      if e.posting = r.posting then (some e, lower rest) else (none, s)
    else (none, s)

theorem translation (xs : List Entry) (r : Receipt) :
    step (lower xs) r = ((receive xs r).1, lower (receive xs r).2) := by
  cases xs with
  | nil => rfl
  | cons x tail =>
    by_cases o : x.operation = r.operation <;>
      by_cases p : x.posting = r.posting <;>
      simp [lower, step, receive, matchesEntry, o, p]

#print axioms consume
#print axioms retain
#print axioms translation
