// An independent view, separate from the program's lookup helper.
function selected(b: Inventory, desk: Desk): Ticket {
  if desk == 1 then b.first else b.second
}

lemma accept(b: Inventory, r: ReserveArgs)
  requires total(b) <= Max
  requires r.order > selected(b,r.desk).order && selected(b,r.desk).status != "Held"
  requires r.units <= b.available
  ensures selected(step(b,Reserve(r)),r.desk) == Ticket(r.order,r.units,"Held")
{}

lemma remember(b: Inventory, r: ReserveArgs)
  requires total(b) <= Max
  requires r.order > selected(b,r.desk).order && selected(b,r.desk).status != "Held"
  requires r.units > b.available
  ensures selected(step(b,Reserve(r)),r.desk) == Ticket(r.order,r.units,"Short")
{}

lemma protect(b: Inventory, c: CancelArgs)
  requires total(b) <= Max
  requires c.order != selected(b,c.desk).order
  ensures selected(step(b,Cancel(c)),c.desk) == selected(b,c.desk)
{}
