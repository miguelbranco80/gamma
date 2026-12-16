//! A failed proof is not a counterexample. Keep one comparison for each
//! plausible pair and close. Branches, aliases and cancelled attempts may still
//! make this pair equal on every execution.
use super::{precise, substitute, to_camel, Flow, Gap, Origin, Release, Rule};
use crate::json::{string, strings};

pub(super) struct Risk {
    field: String,
    argument: String,
    state: String,
    send: usize,
    event: String,
    matching_send: Option<usize>,
    close: usize,
    ordinal: usize,
    via_stay: Option<usize>,
    request: String,
    handle: String,
    saved_path: Option<Vec<String>>,
}

impl Risk {
    pub(super) fn read(
        flow: &Flow,
        closes: &[&Release],
        close: &Release,
        rule: &Rule,
        gap: Gap,
    ) -> Option<Self> {
        let Gap::Sources {
            send,
            request,
            handle,
            via_stay,
        } = gap
        else {
            return None;
        };
        if !precise(request, true) || !precise(&handle, true) {
            return None;
        }
        // A single compatible pair need not identify the same thing. In
        // particular, a job can derive its own id from a request reference.
        // Require a matching name or another aligned send for computed keys.
        let matching_send = matching_send(flow, closes, rule);
        if matching_send.is_none()
            && rule.field != rule.param
            && (matches!(request, Origin::Binary(..)) || matches!(handle, Origin::Binary(..)))
        {
            return None;
        }
        // The source comparison above is in the sender's environment.
        // A replay needs a projection of the state just before the close.
        let saved_path = match close.value.clone().get(&rule.field) {
            Origin::Path(p) if close.unconditional && p[0] == "saved" => Some(p[1..].to_vec()),
            _ => None,
        };
        Some(Self {
            field: rule.field.clone(),
            argument: rule.param.clone(),
            state: close.state.clone(),
            send: send.line,
            event: send.event.clone(),
            matching_send,
            close: close.line,
            ordinal: close.ordinal,
            via_stay,
            request: request.describe(),
            handle: handle.describe(),
            saved_path,
        })
    }

    pub(super) fn plausible(&self, attempts: usize, links: &[(String, String, bool)]) -> bool {
        let field = links.iter().any(|(f, _, _)| f == &self.field);
        let argument = links.iter().any(|(_, p, _)| p == &self.argument);
        // An alternate name on one side often explains the difference.
        // If *both* names map elsewhere, keep the possible swap visible.
        if field || argument {
            return field && argument && self.field == self.argument;
        }
        attempts == 1 || self.field == self.argument || self.matching_send.is_some()
    }

    pub(super) fn json(&self) -> String {
        let path = self
            .saved_path
            .as_ref()
            .map_or_else(|| "null".into(), |p| format!("[{}]", strings(p)));
        let line = |n: Option<usize>| n.map_or_else(|| "null".into(), |n| n.to_string());
        format!(
            concat!(
                r#"{{"field":{},"argument":{},"state":{},"sendLine":{},"closeLine":{},"closeOrdinal":{},"viaStay":{},"#,
                r#""sendEvent":{},"matchingSendLine":{},"requestSource":{},"handleSource":{},"savedPath":{},"payloadKey":{}}}"#
            ),
            string(&self.field),
            string(&self.argument),
            string(&self.state),
            self.send,
            self.close,
            self.ordinal,
            line(self.via_stay),
            string(&self.event),
            line(self.matching_send),
            string(&self.request),
            string(&self.handle),
            path,
            string(&to_camel(&self.argument))
        )
    }

    pub(super) fn print(&self, resource: &str) {
        let via = self
            .via_stay
            .map_or_else(String::new, |line| format!(" after stay L{line}"));
        println!(
            "      Check {} L{} request.{} from {}. In {} L{}#{}{} the source for {}.{} is {}. No key declared.",
            self.event, self.send, self.argument, self.request, self.state, self.close, self.ordinal, via, resource, self.field, self.handle
        );
    }
}

// A renamed argument may agree on first issue and diverge on retry (or
// vice versa). Inspect direct comparisons independently of traversal order.
// One aligned path suggests what to compare, never a universal equality.
fn matching_send(flow: &Flow, closes: &[&Release], rule: &Rule) -> Option<usize> {
    closes.iter().find_map(|close| {
        let key = close.value.clone().get(&rule.field);
        flow.incoming.get(&close.state)?.iter().find_map(|edge| {
            let saved = substitute(&key, &edge.saved)?;
            if !precise(&saved, true) {
                return None;
            }
            edge.sent
                .iter()
                .find(|req| req.op == rule.op && req.params.get(&rule.param) == Some(&saved))
                .map(|req| req.line)
        })
    })
}
