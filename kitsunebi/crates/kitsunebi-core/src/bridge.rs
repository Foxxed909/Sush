//! The page side of the broker: `window.kitsunebi`, injected before any app
//! script runs, and the JSON messages it exchanges with Rust.

use serde::Deserialize;
use serde_json::Value;

pub const SCRIPT: &str = r#"
(() => {
  if (window.kitsunebi) return
  let next = 0
  const pending = new Map()
  const listeners = new Map()
  const invoke = (cmd, args = null) => new Promise((resolve, reject) => {
    const id = ++next
    pending.set(id, { resolve, reject })
    window.ipc.postMessage(JSON.stringify({ id, cmd, args }))
  })
  Object.defineProperty(window, '__kitsunebiReply', { value: (id, ok, value) => {
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    ok ? p.resolve(value) : p.reject(new Error(value))
  } })
  Object.defineProperty(window, '__kitsunebiEmit', { value: (name, payload) => {
    for (const fn of listeners.get(name) || []) { try { fn(payload) } catch (e) { console.error(e) } }
  } })
  const on = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, new Set())
    listeners.get(name).add(fn)
    return () => listeners.get(name)?.delete(fn)
  }
  // Call once the first screen is drawn: the window is shown then.
  const ready = () => requestAnimationFrame(() => requestAnimationFrame(() => invoke('app.ready')))
  Object.defineProperty(window, 'kitsunebi', { value: Object.freeze({ invoke, on, ready }) })
})()
"#;

#[derive(Debug, Deserialize)]
pub struct Message {
    pub id: u64,
    pub cmd: String,
    #[serde(default)]
    pub args: Value,
}

pub fn parse(body: &str) -> Option<Message> {
    serde_json::from_str(body).ok()
}

pub fn reply_js(id: u64, ok: bool, value: &Value) -> String {
    format!("window.__kitsunebiReply({id},{ok},{value})")
}

pub fn emit_js(name: &str, payload: &Value) -> String {
    format!(
        "window.__kitsunebiEmit({},{payload})",
        Value::String(name.to_string())
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_messages() {
        let m = parse(r#"{"id":3,"cmd":"greet","args":{"name":"a"}}"#).unwrap();
        assert_eq!(
            (m.id, m.cmd.as_str(), &m.args),
            (3, "greet", &json!({ "name": "a" }))
        );
        assert!(parse("nope").is_none());
    }

    #[test]
    fn escapes_into_js() {
        assert_eq!(
            emit_js("a\"b", &json!({ "x": "</script>" })),
            r#"window.__kitsunebiEmit("a\"b",{"x":"</script>"})"#
        );
        assert_eq!(
            reply_js(1, false, &json!("bad")),
            r#"window.__kitsunebiReply(1,false,"bad")"#
        );
    }
}
