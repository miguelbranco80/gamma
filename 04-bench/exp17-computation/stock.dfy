// A refused request can remember a quantity larger than the entire batch.
function held(t: Ticket): nat { if t.status == "Held" then t.units else 0 }
function total(b: Inventory): nat {
  b.available + b.fulfilled + held(b.first) + held(b.second)
}

lemma initialStock(initial: G)
  ensures total(start(initial)) == initial
{}

lemma conserve(b: Inventory, e: Input)
  requires total(b) <= Max
  ensures total(step(b,e)) == total(b)
{
  match e
  case Reserve(r) =>
  case Cancel(c) =>
  case Fulfil(f) =>
}

// Apply the one-step result to all prefixes of any finite event sequence.
function run(b: Inventory, history: seq<Input>): Inventory
  requires total(b) <= Max
  ensures total(run(b,history)) == total(b)
  decreases |history|
{
  if |history| == 0 then b else
    (conserve(b,history[0]); run(step(b,history[0]),history[1..]))
}

lemma batch(initial: G, history: seq<Input>)
  ensures total(run(start(initial),history)) == initial
{
  initialStock(initial);
}
