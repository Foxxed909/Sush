//! App files over the `kb://` protocol. Paths are confined to the asset root.

use std::borrow::Cow;
use std::path::Path;

use wry::http::{Request, Response, StatusCode, header::CONTENT_TYPE};

pub const SCHEME: &str = "kb";

/// WebView2 only routes custom schemes as `http://<scheme>.localhost`.
pub fn url(path: &str) -> String {
    let path = path.trim_start_matches('/');
    if cfg!(windows) {
        format!("http://{SCHEME}.localhost/{path}")
    } else {
        format!("{SCHEME}://app/{path}")
    }
}

pub fn is_app_url(url: &str) -> bool {
    if cfg!(windows) {
        url.starts_with(&format!("http://{SCHEME}.localhost/"))
    } else {
        url.starts_with(&format!("{SCHEME}://app/"))
    }
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn status(code: StatusCode) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(code)
        .body(Cow::Borrowed(&[][..]))
        .unwrap()
}

pub fn serve(root: &Path, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    if std::env::var_os("KITSUNEBI_DEBUG").is_some() {
        eprintln!("[kitsunebi] serve {}", request.uri());
    }
    let raw = request.uri().path().trim_start_matches('/');
    let rel = if raw.is_empty() { "index.html" } else { raw };
    let decoded = percent_decode(rel);
    let Ok(file) = root.join(&decoded).canonicalize() else {
        return status(StatusCode::NOT_FOUND);
    };
    if !file.starts_with(root) {
        return status(StatusCode::FORBIDDEN);
    }
    match std::fs::read(&file) {
        Ok(body) => Response::builder()
            .header(CONTENT_TYPE, mime(&file))
            .body(Cow::Owned(body))
            .unwrap(),
        Err(_) => status(StatusCode::NOT_FOUND),
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%' && i + 2 < bytes.len())
            .then(|| std::str::from_utf8(&bytes[i + 1..i + 3]).ok())
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        if let Some(b) = hex {
            out.push(b);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_urls() {
        assert!(is_app_url(&url("index.html")));
        assert!(!is_app_url("https://example.com/"));
        assert!(!is_app_url("file:///etc/passwd"));
    }

    #[test]
    fn decodes_and_confines() {
        assert_eq!(percent_decode("a%20b.html"), "a b.html");
        let root = std::env::temp_dir().join(format!("kb-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("index.html"), "<p>hi</p>").unwrap();
        let root = root.canonicalize().unwrap();
        let ok = serve(
            &root,
            Request::builder()
                .uri("kb://app/index.html")
                .body(vec![])
                .unwrap(),
        );
        assert_eq!(ok.status(), StatusCode::OK);
        let escape = serve(
            &root,
            Request::builder()
                .uri("kb://app/..%2F..%2Fetc%2Fpasswd")
                .body(vec![])
                .unwrap(),
        );
        assert_ne!(escape.status(), StatusCode::OK);
    }
}
