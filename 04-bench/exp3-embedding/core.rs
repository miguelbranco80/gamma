//! Executable finite decisions for two payment tasks and one shared Writer.
//! With no arguments, print all reachable, labelled edges. The model
//! generator consumes the rules instead, without running apply().
use std::collections::{HashSet, VecDeque};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Phase {
    Empty,
    Accepted,
    Sent,
    Looking,
    Queued,
    Writing,
    Watching,
    Paid,
    Cancelled,
}

#[derive(Clone, Copy, Debug)]
enum Input {
    Submit,
    Open,
    Cancel,
    Ack,
    Lost,
    Found,
    Flush,
    Uncertain,
    Confirm,
}

#[derive(Clone, Copy, Debug)]
enum Command {
    Start,
    Pay,
    Stop,
    Enqueue,
    Lookup,
    Write,
    WriteBoth,
    Watch,
    Answer,
}

#[derive(Clone, Copy, Debug)]
enum Peer {
    Any,
    Include,
    Alone,
    More,
    Last,
}
#[derive(Clone, Copy, Debug)]
enum Head {
    Free,
    Idle,
    Mine,
}
#[derive(Clone, Copy, Debug)]
enum Move {
    Keep,
    Take,
    Advance,
    Clear,
}

#[derive(Clone, Copy)]
struct Rule(Input, Phase, Peer, Head, Phase, Move, Command);

fn rules() -> Vec<Rule> {
    use {Command::*, Head::*, Input::*, Move::*, Peer::*, Phase::*};
    vec![
        Rule(Submit, Empty, Any, Free, Accepted, Keep, Start),
        Rule(Open, Accepted, Any, Free, Sent, Keep, Pay),
        Rule(Cancel, Accepted, Any, Free, Cancelled, Keep, Stop),
        Rule(Ack, Sent, Any, Free, Queued, Keep, Enqueue),
        Rule(Lost, Sent, Any, Free, Looking, Keep, Lookup),
        Rule(Found, Looking, Any, Free, Queued, Keep, Enqueue),
        Rule(Flush, Queued, Alone, Idle, Writing, Take, Write),
        Rule(Flush, Queued, Include, Idle, Writing, Take, WriteBoth),
        Rule(Uncertain, Writing, Any, Mine, Watching, Keep, Watch),
        Rule(Confirm, Writing, More, Mine, Paid, Advance, Answer),
        Rule(Confirm, Writing, Last, Mine, Paid, Clear, Answer),
        Rule(Confirm, Watching, More, Mine, Paid, Advance, Answer),
        Rule(Confirm, Watching, Last, Mine, Paid, Clear, Answer),
    ]
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
struct State {
    tasks: [Phase; 2],
    head: usize, // 0 if idle, otherwise 1 or 2
}

impl State {
    fn apply(self, i: usize, rule: Rule) -> Option<Self> {
        let Rule(_, from, peer, head, to, movement, _) = rule;
        let j = 3 - i;
        let other = self.tasks[j - 1];
        let selected = match head {
            Head::Free => true,
            Head::Idle => self.head == 0,
            Head::Mine => self.head == i,
        };
        let matches = match peer {
            Peer::Any => true,
            Peer::Alone => other != Phase::Queued,
            Peer::Include => other == Phase::Queued,
            Peer::More => other == Phase::Writing,
            Peer::Last => other != Phase::Writing,
        };
        if self.tasks[i - 1] != from || !selected || !matches {
            return None;
        }
        let mut next = self;
        next.tasks[i - 1] = to;
        if let Peer::Include = peer {
            next.tasks[j - 1] = Phase::Writing;
        }
        next.head = match movement {
            Move::Keep => self.head,
            Move::Take => i,
            Move::Advance => j,
            Move::Clear => 0,
        };
        Some(next)
    }

    fn key(self) -> String {
        format!("{:?} {:?} {}", self.tasks[0], self.tasks[1], self.head)
    }
}

fn main() {
    let rules = rules();
    if std::env::args().nth(1).as_deref() == Some("rules") {
        for Rule(e, from, peer, head, to, movement, command) in rules {
            println!("{e:?} {from:?} {peer:?} {head:?} {to:?} {movement:?} {command:?}");
        }
        return;
    }
    let start = State {
        tasks: [Phase::Empty; 2],
        head: 0,
    };
    let mut todo = VecDeque::from([start]);
    let mut seen = HashSet::from([start]);
    while let Some(s) = todo.pop_front() {
        for i in 1..=2 {
            let mut enabled = HashSet::new();
            for &r in &rules {
                if let Some(next) = s.apply(i, r) {
                    let tag = format!("{:?}", r.0);
                    assert!(enabled.insert(tag.clone()), "ambiguous input");
                    println!("{} {tag} {i} {} {:?}", s.key(), next.key(), r.6);
                    if seen.insert(next) {
                        todo.push_back(next);
                    }
                }
            }
        }
    }
}
