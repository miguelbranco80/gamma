# Gamma, Part 2 — Every unit accounted for. Wrong order cancelled.

*Draft. Written with coding agents. The [companion repository](https://github.com/miguelbranco80/gamma/tree/0abf446a) contains the experiments, including the ones that failed. These are local tests with SQLite and simulated services.*

I’ve spent a slightly unreasonable amount of time trying to answer a question about code written by agents. If the agent writes the implementation, the tests and the proof, how many independent opinions do I have?

I now have a rather good example.

A warehouse has ten units in stock and two desks taking orders. The first desk asks for eleven. The warehouse says no. The second desk reserves one and then cancels it.

How much stock is available?

Twenty.

## The arithmetic was impeccable

In [Part 1](https://notes.spacebase.org/posts/gamma-part-1-a-language-for-understanding-what-coding-agents-write/) I described Gamma, an experimental language for writing durable programs that a human might still be able to understand after the fifth agent has had a go at them.

Here’s the [actual line](exp16-transfer/stock/app.gamma) that refunds a reservation.

```gamma
let next = book with { available: book.available + old.units }
```

We deliberately changed `old.units` to `book.first.units`. The first desk had kept a record of its refused order. Nine plus eleven is indeed twenty.

If the refused order is sufficiently large, Gamma's arithmetic checker finds an overflow. We replayed one in SQLite. The transaction failed and the hold survived. With eleven, the transaction committed.

There was real progress in the arithmetic checker. On the original program it could now establish the safety of the refund and fulfilment additions where the earlier version left questions open. I could say that it went from 150 to 156 out of 156 checks. I should probably also mention that 144 of those checks were about validators.

The number I cared about was ten.

## How much mathematics do I have to write?

What I'd like to write is that the stock is always accounted for. I can even tell you what counts as stock. A refused order for eleven units counts for zero. Here is the entire quantity definition in the latest experiment, in Dafny.

```dafny
function held(t: Ticket): nat { if t.status == "Held" then t.units else 0 }
function total(b: Inventory): nat {
  b.available + b.fulfilled + held(b.first) + held(b.second)
}
```

I chose conservation and supplied that definition. A small experimental tool reads the Gamma source, translates the initializer and the handlers, and supplies the rest of the argument. We start with the right quantity. Take any admissible state and any event. Show that the quantity stays the same. Then apply that result as many times as you like.

Dafny verified the resulting model for every finite sequence of events. The first version took 35 handwritten lines for this argument. After pulling out the induction, the [five-line file](exp17-computation/stock.dfy) includes a comment. We ran the [same proof template](exp17-computation/step.dfy.in) on an hourglass. The definition of the amount of sand took one line.

A few qualifications matter. This is a prototype for one-state machines with a single initial quantity and pure updates. The translator is separate from the main compiler. A mistake in it can invalidate the connection to the running code. The proof says nothing about the SQLite implementation. And we knew what the bugs were when we wrote these claims.

Here’s what happened when we went back to the [five original warehouse mistakes](exp17-computation/README.md#back-to-the-two-desks).

| Deliberate edit | Did conservation catch it? |
| --- | --- |
| Refund the other desk’s quantity | Yes |
| Replace the running total with the last shipment | Yes |
| Refuse an order that fits exactly | No |
| Forget the record of a refusal | No |
| Let yesterday’s cancellation cancel today’s order | No |

That last one took me a moment. The wrong customer loses a reservation. Their units go straight back into stock. Every unit is accounted for.

We added three [short rules about tickets](exp17-computation/tickets.dfy). All five faulty versions now failed a proof. Both harmless rewrites passed.

So we changed the answer to a customer from `Busy` to `Short`.

Every proof passed. An old SQLite test caught it.

## The remarkably productive number one

This started with [a payment of 100](safety-attribution.md). We made a fake compliance service accept anything up to 50. In one run we changed a single argument in the Gamma application. In a second run we left the application alone and changed what the SQLite adapter wrote into the outgoing message.

In both cases compliance checked 1. The bank received an instruction to pay 100. All 20 payout tests passed in each case.

We added a way to say which original request an outgoing command has to agree with, and checked the persisted command too. We also [looked at what the recipient saw](delivery-audit/README.md). A proof about what I asked the bank to do stops being terribly persuasive the moment the bank does something else.

There’s an awkward design problem here. A compiler can generate the argument that an equation holds on every path. If it also decides which quantity matters by looking at what the application happens to add, it may very efficiently prove that nine plus eleven is twenty.

## We gave the agents five releases

We ran [three paired histories](agent-maintenance.md) in Gamma and TypeScript. Same SQLite runner, same external services, same changes to make. The TypeScript version had been given some thought, including distinct types for different approvals.

On the second release, extracting a helper broke the generated model in all three Gamma histories. The executable code still built. Our verification machinery had acquired an opinion about refactoring.

On the fifth release the agents had to carry an optional reference through to the public receipt. In all three Gamma histories they stored it in the TypeScript wrapper.

I have apparently managed to design a programming language in which one of the most popular features is TypeScript.

There was no clear maintenance winner. Gamma caught a dropped check before execution. A small guard in TypeScript caught the same error at runtime. The fifth release is the result I keep coming back to. If the field the customer sees lives outside the model, what exactly did we establish about the receipt?

## A sleeping task can be due

I also went back to [Pi Durable](exp7-pi/README.md#the-first-gamma-rule-also-missed-a-wake). One of the questions was whether we could write the decision to wake a worker in Gamma.

At 1,999 milliseconds the task was sleeping. At 2,000 milliseconds the task was still sleeping. Our first Gamma planner said to leave it alone in both cases. Pi knew that the timer was due in the second case.

The experiment kept Pi's alarm and combined its wake decision with an extra recovery check. We also forced a pass on databases where both said to park, to see what we would have missed. The useful part of having a second implementation was finding a reason to keep the first one.

## Fifteen out of fifteen

We froze the verifier, had agents build [three new applications](exp16-transfer/README.md), and had other agents introduce five type-correct mistakes in each. We compared the original executable with each changed version. In every case Gamma found a difference it could replay. That was the most encouraging result I'd seen in days.

Then we asked for a feature.

Allow a charging station twenty seconds instead of ten to acknowledge a stop. We combined that change with each of the five charging mistakes. In four cases the short review was **byte for byte identical** to the review of the requested change alone.

The first difference was quite correct. The timeout had changed. In one version the bill had also gone from four cents to three.

The detailed reports had more information. Comparing against a version with just the approved timeout change exposed all five differences. That's a useful way to organize work when you can isolate a change. It is also a fairly damning result for a tool intended to help people read less code.

## Where that leaves Gamma

I still want the machine. It tells me where the program can wait, what it remembers and what can arrive next. I also want to write a perfectly ordinary binary search inside one of those decisions without turning each iteration into a durable event.

We [ran the ordinary algorithms too](exp17-computation/README.md). The recursive search and a separate iterative version shared a mathematical description of where the answer could be. We proved they agreed after sorting. Meanwhile, just computing the length of a linked list of 512 elements in the generated implementation submitted 131,328 cells for copying. At 2,048 elements the search exhausted the host stack on our machine.

A termination proof and a stack overflow make quite a nice pair.

The part I think we can take off the author's plate is the repetitive argument that takes a short claim over one decision and carries it through every possible history in the supported model. The part I'd like to put directly in front of a human reviewer is the claim itself.

The stock equation still looks obviously right to me. I'd now like to see the line about whose order I just cancelled.
