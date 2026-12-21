// A refused request can remember a quantity larger than the entire batch.
function held(t: Ticket): nat { if t.status == "Held" then t.units else 0 }
function total(b: Inventory): nat {
  b.available + b.fulfilled + held(b.first) + held(b.second)
}
