use std::fmt::Write;

// The compiler is std-only. Escape every source-derived string, including
// control characters that Rust's Debug formatting would render as \u{..}.
pub fn string(s: &str) -> String {
    let mut out = String::from("\"");
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c < ' ' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn strings(items: &[String]) -> String {
    items
        .iter()
        .map(|s| string(s))
        .collect::<Vec<_>>()
        .join(",")
}
