-- One existing instance, current schema, one fixed build. We project
-- committed transactions to the saved result and outstanding work.
-- Callbacks, payloads and scheduling can propose arbitrary later exits.
-- This models the worker rules. It does not verify SQLite or TypeScript.
namespace FinalReads

abbrev Attempt := Nat × Nat

structure Row (S : Type) where
  state : S
  revision : Nat
  terminal : Bool
  attempts : List Attempt
  alarms : List Nat

structure Store (S : Type) where
  row : Row S
  consumed : List Nat

structure Exit (S : Type) where
  next : S
  entered : Bool
  queued : List Attempt
  armed : List Nat

variable {S A L : Type} (done : S → Bool)

-- Entry cancels all older work. A stay may keep outstanding work.
def save (db : Store S) (e : Exit S) : Store S :=
  let requests := if e.entered then e.queued else db.row.attempts ++ e.queued
  let alarms := if e.entered then e.armed else db.row.alarms ++ e.armed
  ⟨⟨e.next, db.row.revision + 1, done e.next, requests, alarms⟩, db.consumed⟩

inductive Action (S : Type) where
  | create (candidate : S)
  | reopen
  | caller (id : Option Nat) (proposal : Exit S)
  | reply (key : Attempt) (proposal : Exit S)
  | timer (key : Nat) (proposal : Exit S)
  | replay (proposal : Exit S)
  | claims (change : List Attempt → List Attempt)

-- Claims, resets and recovery select existing attempts. Actual decisions
-- caused by the pump go through reply (including crash) or timer.
def dispatch (db : Store S) (e : Exit S) : Store S :=
  if db.row.terminal then db else save done db e

def step (db : Store S) : Action S → Store S
  | .create _ | .reopen => db
  | .caller none e | .replay e => dispatch done db e
  | .caller (some id) e =>
    if db.consumed.contains id then db
    else dispatch done {db with consumed := id :: db.consumed} e
  | .reply key e =>
    if db.row.attempts.contains key then
      dispatch done {db with row.attempts := db.row.attempts.erase key} e
    else db
  | .timer key e =>
    if db.row.alarms.contains key then
      dispatch done {db with row.alarms := db.row.alarms.erase key} e
    else db
  | .claims change =>
    if db.row.attempts.isEmpty then db else {db with row.attempts := change db.row.attempts}

def run (db : Store S) : List (Action S) → Store S
  | [] => db
  | a :: rest => run (step done db a) rest

-- A fresh event ID can change the database even when the result is fixed.
theorem stable (s : S) (n : Nat) (seen : List Nat) (actions : List (Action S)) :
    (run done ⟨⟨s,n,true,[],[]⟩,seen⟩ actions).row = ⟨s,n,true,[],[]⟩ := by
  induction actions generalizing seen with
  | nil => rfl
  | cons a rest ih =>
    rw [run]
    cases a with
    | caller id e =>
      cases id with
      | none => exact ih seen
      | some k =>
        rw [step]
        split
        · exact ih seen
        · exact ih (k :: seen)
    | _ => exact ih seen

-- The program check requires every terminal route to enter, with no
-- newly queued commands or alarms. Reachability is a separate question.
def Checked (e : Exit S) : Prop :=
  done e.next = true → e.entered = true ∧ e.queued = [] ∧ e.armed = []

theorem afterCommit (read : S → A) (db : Store S) (e : Exit S)
    (checked : Checked done e) (terminal : done e.next = true) (actions : List (Action S)) :
    let initial := save done db e
    let later := run done initial actions
    later.row = initial.row ∧ read later.row.state = read e.next := by
  obtain ⟨entered,queued,armed⟩ := checked terminal
  dsimp only [save]
  rw [entered,queued,armed,terminal]
  have h := stable done e.next (db.row.revision + 1) db.consumed actions
  exact ⟨h, congrArg (fun row => read row.state) h⟩

-- The caller sees only the label. Covering every nonterminal output is
-- essential, even if a sample has never produced one of those labels.
theorem afterLabel (read : S → A) (label : A → L) (live final : List L)
    (covers : ∀ s, done s = false → label (read s) ∈ live)
    (apart : ∀ x, x ∈ live → x ∈ final → False)
    (db : Store S) (e : Exit S) (checked : Checked done e)
    (seen : label (read e.next) ∈ final) (actions : List (Action S)) :
    read (run done (save done db e) actions).row.state = read e.next := by
  cases h : done e.next with
  | true => exact (afterCommit done read db e checked h actions).2
  | false => exact False.elim (apart _ (covers _ h) seen)

#print axioms stable
#print axioms afterCommit
#print axioms afterLabel
end FinalReads
