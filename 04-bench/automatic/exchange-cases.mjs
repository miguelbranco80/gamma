// Shared executable fixtures for the exchange tests and independent finite audit.
export const quote = `module Quote
version 1
type Positive = Int where self > 0
external Desk {
  send readonly quote(sum: Positive, timeout: Duration) -> Approved(String) | TimedOut
  send buy(cost: Positive, permit: String, timeout: Duration) -> Paid | TimedOut | UncertainCrash
}
states v1 { Checking Paying terminal Done }
machine Quote(price: Positive, tax: Positive) uses Desk {
  init() => { send Desk.quote(price + tax, timeout: 1s) enter Checking }
  state Checking {
    on Desk.quote::Approved(grant) => { send Desk.buy(price * 2, grant, timeout: 1s) enter Paying }
    on Desk.quote::TimedOut => enter Done
  }
  state Paying { on Desk.buy::{Paid | TimedOut | UncertainCrash} => enter Done }
}`;

export const stays = quote.slice(0,quote.indexOf("states v1")) + `event { Submit { price: Positive } Adjust { price: Positive } }
states v1 { Idle Checking(Positive) Paying terminal Done }
machine Quote(id: String) uses Desk {
  init() => enter Idle
  state Idle {
    defer Adjust
    on Submit(s) => { send Desk.quote(s.price + 2, timeout: 1s) enter Checking(s.price) }
  }
  state Checking(old) {
    ignore Submit
    on Adjust(a) => stay Checking(old)
    on Desk.quote::Approved(grant) => { send Desk.buy(old * 2, grant, timeout: 1s) enter Paying }
    on Desk.quote::TimedOut => enter Done
  }
  state Paying {
    ignore Submit
    ignore Adjust
    on Desk.buy::{Paid | TimedOut | UncertainCrash} => enter Done
  }
}`;
