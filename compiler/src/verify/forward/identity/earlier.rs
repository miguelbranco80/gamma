//! A retry may use a fixed argument while the job comes from storage.
//! Check their relation before the retry by substituting both expressions
//! through every predecessor. Unresolved arrivals cannot travel backwards.
use super::{precise, substitute, Flow, Gap, Origin, Release, Rule};

fn saved(value: &Origin) -> bool {
    match value {
        Origin::Path(path) => path[0] == "saved",
        Origin::Binary(_, a, b) => saved(a) || saved(b),
        _ => false,
    }
}

impl Flow {
    pub(super) fn infer(
        &self,
        close: &Release,
        rule: &Rule,
        mut equal: impl FnMut(&Origin, &Origin) -> bool,
    ) -> Result<(), Gap<'_>> {
        let mut remaining = 512;
        self.check(close, rule, |from, request, handle| {
            equal(request, handle)
                || self.earlier(from, request, handle, &mut remaining, &mut equal)
        })
    }

    fn earlier(
        &self,
        from: &str,
        request: &Origin,
        handle: &Origin,
        remaining: &mut usize,
        equal: &mut impl FnMut(&Origin, &Origin) -> bool,
    ) -> bool {
        let mut pending = vec![(from.to_string(), request.clone(), handle.clone())];
        let mut seen = Vec::new();
        let mut grounded = false;
        while let Some(pair) = pending.pop() {
            if seen.contains(&pair) {
                continue;
            }
            let (state, a, b) = &pair;
            if !(saved(a) || saved(b)) || !precise(a, false) || !precise(b, false) {
                return false;
            }
            let Some(edges) = self.incoming.get(state) else {
                return false;
            };
            if edges.len() > *remaining {
                return false;
            }
            *remaining -= edges.len();
            for edge in edges {
                let (Some(x), Some(y)) = (substitute(a, &edge.saved), substitute(b, &edge.saved))
                else {
                    // This predecessor saved a different constructor.
                    continue;
                };
                if x.size() > 256 || y.size() > 256 || !precise(&x, true) || !precise(&y, true) {
                    return false;
                }
                if equal(&x, &y) {
                    grounded = true;
                } else {
                    pending.push((edge.from.clone(), x, y));
                }
            }
            seen.push(pair);
        }
        grounded
    }
}
