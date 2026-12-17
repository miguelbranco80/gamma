//! Decode only the flat, labelled graph emitted by TLC. Parse the raw
//! text before a graph viewer can merge two edges with the same endpoints.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Default)]
pub(in crate::verify) struct State {
    pub seen: BTreeSet<String>,
    pub recent: Option<BTreeSet<String>>,
    pub retry_turns: Option<BTreeSet<String>>,
    pub handles: BTreeMap<String, bool>,
    pub slots: BTreeMap<String, String>,
    pub required: Option<bool>,
    pub tag: String,
    pub pending: Vec<String>,
    pub batch_action: Option<String>,
    pub queue: Vec<String>,
    pub replay: bool,
    pub past: Option<bool>,
    pub cutoff_turn: Option<bool>,
    pub timer: Option<u8>,
    pub sent: BTreeMap<String, u64>,
    pub numbers: BTreeMap<String, u64>,
    pub bits: BTreeMap<String, Option<bool>>,
}

fn quoted(s: &str) -> Option<String> {
    let v = s.trim().strip_prefix('"')?.strip_suffix('"')?;
    (!v.is_empty() && !v.contains('"')).then(|| v.to_owned())
}

fn items(s: &str, open: &str, close: &str) -> Option<Vec<String>> {
    let list = s.strip_prefix(open)?.strip_suffix(close)?.trim();
    if list.is_empty() {
        Some(vec![])
    } else {
        list.split(',').map(quoted).collect()
    }
}

impl State {
    fn parse(label: &str) -> Option<Self> {
        let plain = label.replace(r#"\""#, "\"").replace(r"\n", " ");
        Self::read(&plain.replace(r"/\\", r"/\"))
    }

    pub(in crate::verify) fn read(plain: &str) -> Option<Self> {
        let mut fields = BTreeMap::new();
        for field in plain.split(r"/\").skip(1) {
            let (name, value) = field.trim().split_once(" = ")?;
            if fields.insert(name, value).is_some() {
                return None;
            }
        }
        let flag = |key: &str| match *fields.get(key)? {
            "TRUE" => Some(true),
            "FALSE" => Some(false),
            _ => None,
        };
        let outbox = *fields.get("outbox")?;
        let batch_action = match fields.get("batchAction") {
            Some(v) if outbox.starts_with("<<") => Some(quoted(v)?),
            Some(_) => return None,
            None => None,
        };
        let pending = if batch_action.is_some() {
            items(outbox, "<<", ">>")?
        } else {
            let mut pending = match outbox {
                "\"NONE\"" => vec![],
                v if v.starts_with('{') => items(v, "{", "}")?,
                v => vec![quoted(v)?],
            };
            // A slot suffixed #n must have every predecessor. Decoding a
            // sparse set as a smaller count would hide a broken retirement.
            let raw: BTreeSet<_> = pending.iter().cloned().collect();
            if raw.len() != pending.len() { return None; }
            for token in &mut pending {
                if let Some((op, index)) = token.split_once('#') {
                    let n: usize = index.parse().ok()?;
                    if n < 2 || index != n.to_string() || !raw.contains(op)
                        || (n > 2 && !raw.contains(&format!("{op}#{}", n - 1))) {
                        return None;
                    }
                    *token = op.to_owned();
                }
            }
            pending.sort();
            pending
        };
        let set = |v: &str| -> Option<BTreeSet<String>> {
            let keys = items(v, "{", "}")?;
            let distinct: BTreeSet<_> = keys.iter().cloned().collect();
            (keys.len() == distinct.len()).then_some(distinct)
        };
        let timer = match fields.get("timerTurn").copied() {
            None => None,
            Some(v @ ("0" | "1" | "2")) => Some(v.parse().ok()?),
            _ => return None,
        };
        let mut handles = BTreeMap::new();
        let mut slots = BTreeMap::new();
        let mut sent = BTreeMap::new();
        let mut numbers = BTreeMap::new();
        let mut bits = BTreeMap::new();
        for (&key, &value) in &fields {
            if let Some(name) = key.strip_prefix("lin_") {
                handles.insert(name.to_owned(), flag(key)?);
            } else if let Some(name) = key.strip_prefix("slot_") {
                slots.insert(name.to_owned(), quoted(value)?);
            } else if key.starts_with("sent_") {
                sent.insert(key.into(), value.parse().ok()?);
            } else if let Some(name) = key.strip_prefix("bit_") {
                bits.insert(
                    name.into(),
                    match value {
                        "0" => Some(false),
                        "1" => Some(true),
                        "2" => None,
                        _ => return None,
                    },
                );
            } else if let Some(name) = key.strip_prefix("num_") {
                numbers.insert(name.into(), value.parse().ok()?);
            } else if !matches!(
                key,
                "state"
                    | "outbox"
                    | "batchAction"
                    | "deferred"
                    | "replay_pending"
                    | "seen"
                    | "recent"
                    | "retryTurns"
                    | "timerTurn"
                    | "cutoffTurn"
                    | "past_safe_until"
                    | "linear_live"
                    | "required_live"
            ) {
                // A policy comparison must never erase an unknown variable.
                return None;
            }
        }
        let required = if handles.is_empty() {
            if fields.contains_key("required_live") {
                return None;
            }
            Some(flag("linear_live")?)
        } else {
            if fields.contains_key("linear_live") {
                return None;
            }
            if fields.contains_key("required_live") {
                Some(flag("required_live")?)
            } else {
                None
            }
        };
        Some(Self {
            seen: set(fields.get("seen")?)?,
            recent: match fields.get("recent") {
                Some(v) => Some(set(v)?),
                _ => None,
            },
            retry_turns: match fields.get("retryTurns") {
                Some(v) => Some(set(v)?),
                _ => None,
            },
            handles,
            slots,
            required,
            sent,
            numbers,
            bits,
            tag: quoted(fields.get("state")?)?,
            pending,
            batch_action,
            queue: items(fields.get("deferred")?, "<<", ">>")?,
            replay: flag("replay_pending")?,
            past: if fields.contains_key("past_safe_until") {
                Some(flag("past_safe_until")?)
            } else {
                None
            },
            cutoff_turn: if fields.contains_key("cutoffTurn") {
                Some(flag("cutoffTurn")?)
            } else {
                None
            },
            timer,
        })
    }
}

#[derive(Debug)]
pub(super) struct Node<'a> {
    pub state: State,
    pub steps: BTreeMap<&'a str, i64>,
}

#[derive(Debug)]
pub(super) struct Graph<'a> {
    pub initial: BTreeSet<i64>,
    pub nodes: BTreeMap<i64, Node<'a>>,
    pub edges: usize,
}

pub(super) fn parse(
    raw: &str,
    distinct: usize,
    generated: usize,
    starts: usize,
) -> Option<Graph<'_>> {
    if !raw.starts_with("strict digraph DiskGraph {") || !raw.trim_end().ends_with('}') {
        return None;
    }
    let mut nodes: BTreeMap<i64, Node<'_>> = BTreeMap::new();
    let mut initial = BTreeSet::new();
    let mut edges = 0usize;
    for line in raw.lines().map(str::trim) {
        // TLC 2.19 sometimes also dumps the implicit stuttering step
        // for temporal checks. It has no input and is not a Next edge.
        if let Some(pair) = line.strip_suffix(" [style=\"dashed\"];") {
            let (a, b) = pair.split_once(" -> ")?;
            if a != b || !nodes.contains_key(&a.parse::<i64>().ok()?) {
                return None;
            }
            continue;
        }
        let Some((ids, label)) = line.split_once(" [label=\"") else {
            if line.contains(" -> ") {
                return None;
            }
            continue;
        };
        if let Some((from, to)) = ids.split_once(" -> ") {
            let (action, _) = label.split_once("\",color=")?;
            let source = nodes.get_mut(&from.parse::<i64>().ok()?)?;
            // A branch in this exporter has one successor per source.
            if source.steps.insert(action, to.parse().ok()?).is_some() {
                return None;
            }
            edges += 1;
        } else {
            let id = ids.parse().ok()?;
            let body = if let Some(text) = label.strip_suffix("\",style = filled]") {
                if !initial.insert(id) {
                    return None;
                }
                text
            } else if let Some((text, _)) = label.split_once("\",tooltip=") {
                text
            } else {
                label.strip_suffix("\"];")?
            };
            let node = Node {
                state: State::parse(body)?,
                steps: BTreeMap::new(),
            };
            if nodes.insert(id, node).is_some() {
                return None;
            }
        }
    }
    // TLC generates one state per disjunct, but fills a single DOT node
    // when two assignments coincide. No symmetry or extra constraints.
    if initial.is_empty()
        || initial.len() > starts
        || nodes.len() != distinct
        || edges.checked_add(starts)? != generated
    {
        return None;
    }
    let mut reached = BTreeSet::new();
    let mut todo: Vec<_> = initial.iter().copied().collect();
    while let Some(id) = todo.pop() {
        if reached.insert(id) {
            todo.extend(nodes.get(&id)?.steps.values().copied());
        }
    }
    (reached.len() == distinct).then_some(Graph {
        initial,
        nodes,
        edges,
    })
}
