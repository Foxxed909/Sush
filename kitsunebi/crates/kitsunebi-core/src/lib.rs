//! Kitsunebi core: one native window, the system webview, app files served
//! over the `kb://` protocol, and a typed command broker between the page and
//! Rust.
//!
//! ```no_run
//! kitsunebi_core::App::new("Hello")
//!     .assets("./dist")
//!     .command("greet", |args, _ctx| Ok(serde_json::json!(format!("hi {}", args["name"]))))
//!     .run();
//! ```

mod assets;
mod bridge;
mod probe;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use serde_json::{Value, json};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

pub use bridge::Message;

fn debug(line: &str) {
    if std::env::var_os("KITSUNEBI_DEBUG").is_some() {
        eprintln!("[kitsunebi] {line}");
    }
}

/// What a command handler can do besides returning a value.
pub struct Ctx {
    proxy: EventLoopProxy<UserEvent>,
}

impl Ctx {
    /// Send an event to the page: `kitsunebi.on(name, payload => ...)`.
    pub fn emit(&self, name: &str, payload: Value) {
        let _ = self
            .proxy
            .send_event(UserEvent::Emit(name.to_string(), payload));
    }
    pub fn set_title(&self, title: &str) {
        let _ = self
            .proxy
            .send_event(UserEvent::SetTitle(title.to_string()));
    }
    pub fn quit(&self) {
        let _ = self.proxy.send_event(UserEvent::Quit);
    }
}

pub type Command = Box<dyn Fn(Value, &Ctx) -> Result<Value, String>>;

#[derive(Debug)]
pub enum UserEvent {
    Reply { id: u64, ok: bool, value: Value },
    Emit(String, Value),
    SetTitle(String),
    Ready,
    Quit,
}

pub struct App {
    title: String,
    size: (f64, f64),
    root: PathBuf,
    entry: String,
    commands: HashMap<String, Command>,
    probe: bool,
}

impl App {
    pub fn new(title: impl Into<String>) -> Self {
        App {
            title: title.into(),
            size: (1000.0, 700.0),
            root: PathBuf::from("."),
            entry: "index.html".into(),
            commands: HashMap::new(),
            probe: false,
        }
    }

    /// The folder the app's files are served from, as `kb://app/<path>`.
    pub fn assets(mut self, dir: impl Into<PathBuf>) -> Self {
        self.root = dir.into();
        self
    }

    pub fn entry(mut self, file: impl Into<String>) -> Self {
        self.entry = file.into();
        self
    }

    pub fn size(mut self, width: f64, height: f64) -> Self {
        self.size = (width, height);
        self
    }

    /// Register a command the page calls with `kitsunebi.invoke(name, args)`.
    pub fn command<F>(mut self, name: &str, handler: F) -> Self
    where
        F: Fn(Value, &Ctx) -> Result<Value, String> + 'static,
    {
        self.commands.insert(name.to_string(), Box::new(handler));
        self
    }

    /// Measure the launch: print one JSON line once the page calls
    /// `kitsunebi.ready()`, then quit.
    pub fn probe(mut self, on: bool) -> Self {
        self.probe = on;
        self
    }

    pub fn run(self) -> ! {
        let started = Instant::now();
        linux_render_defaults();
        let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
        let proxy = event_loop.create_proxy();
        let window = WindowBuilder::new()
            .with_title(&self.title)
            .with_inner_size(LogicalSize::new(self.size.0, self.size.1))
            // Shown once the page is drawn. WebKitGTK does not load into a
            // hidden window, so Linux shows it straight away.
            .with_visible(cfg!(any(target_os = "linux", target_os = "freebsd")))
            .build(&event_loop)
            .expect("could not open a window");

        let root = Arc::new(self.root.canonicalize().unwrap_or(self.root.clone()));
        let commands = self.commands;
        let ctx = Ctx {
            proxy: proxy.clone(),
        };
        let ipc_proxy = proxy.clone();
        let builder = WebViewBuilder::new()
            .with_url(assets::url(&self.entry))
            .with_initialization_script(bridge::SCRIPT)
            .with_custom_protocol(assets::SCHEME.into(), move |_id, request| {
                assets::serve(&root, request)
            })
            // Only the app's own pages may navigate the window or reach Rust.
            .with_navigation_handler(|url| {
                let ok = assets::is_app_url(&url);
                debug(&format!(
                    "navigate {url} -> {}",
                    if ok { "allowed" } else { "blocked" }
                ));
                ok
            })
            .with_ipc_handler(move |request| {
                debug(&format!("ipc from {} : {}", request.uri(), request.body()));
                if !assets::is_app_url(&request.uri().to_string()) {
                    return;
                }
                let Some(msg) = bridge::parse(request.body()) else {
                    return;
                };
                let reply = match msg.cmd.as_str() {
                    "app.ready" => {
                        let _ = ipc_proxy.send_event(UserEvent::Ready);
                        Ok(Value::Null)
                    }
                    "app.version" => Ok(json!(env!("CARGO_PKG_VERSION"))),
                    "app.quit" => {
                        ctx.quit();
                        Ok(Value::Null)
                    }
                    "window.setTitle" => {
                        ctx.set_title(msg.args.as_str().unwrap_or_default());
                        Ok(Value::Null)
                    }
                    "os.info" => {
                        Ok(json!({ "os": std::env::consts::OS, "arch": std::env::consts::ARCH }))
                    }
                    name => match commands.get(name) {
                        Some(handler) => handler(msg.args, &ctx),
                        None => Err(format!("unknown command: {name}")),
                    },
                };
                let (ok, value) = match reply {
                    Ok(v) => (true, v),
                    Err(e) => (false, Value::String(e)),
                };
                let _ = ipc_proxy.send_event(UserEvent::Reply {
                    id: msg.id,
                    ok,
                    value,
                });
            });

        #[cfg(not(any(target_os = "linux", target_os = "freebsd")))]
        let webview = builder
            .build(&window)
            .expect("could not create the webview");
        #[cfg(any(target_os = "linux", target_os = "freebsd"))]
        let webview = {
            use tao::platform::unix::WindowExtUnix;
            use wry::WebViewBuilderExtUnix;
            builder
                .build_gtk(window.default_vbox().expect("no gtk box"))
                .expect("could not create the webview")
        };

        let probe = self.probe;
        event_loop.run(move |event, _, flow| {
            *flow = ControlFlow::Wait;
            match event {
                Event::UserEvent(UserEvent::Reply { id, ok, value }) => {
                    let _ = webview.evaluate_script(&bridge::reply_js(id, ok, &value));
                }
                Event::UserEvent(UserEvent::Emit(name, payload)) => {
                    let _ = webview.evaluate_script(&bridge::emit_js(&name, &payload));
                }
                Event::UserEvent(UserEvent::SetTitle(t)) => window.set_title(&t),
                Event::UserEvent(UserEvent::Ready) => {
                    // Shown on the first painted frame, so it never flashes empty.
                    window.set_visible(true);
                    if probe {
                        probe::report(started.elapsed());
                        *flow = ControlFlow::Exit;
                    }
                }
                Event::UserEvent(UserEvent::Quit)
                | Event::WindowEvent {
                    event: WindowEvent::CloseRequested,
                    ..
                } => *flow = ControlFlow::Exit,
                _ => {}
            }
        })
    }
}

/// With no GPU, WebKitGTK composites on Mesa's software renderer, which costs
/// ~115 MB for nothing visible. Turn compositing off there unless the user
/// asks for it with KITSUNEBI_GPU=1. Must run before GTK starts.
fn linux_render_defaults() {
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    {
        let has_gpu = std::path::Path::new("/dev/dri").exists();
        if has_gpu || std::env::var_os("KITSUNEBI_GPU").is_some() {
            return;
        }
        for key in [
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "WEBKIT_DISABLE_DMABUF_RENDERER",
        ] {
            if std::env::var_os(key).is_none() {
                // SAFETY: called on the main thread before any other thread exists.
                unsafe { std::env::set_var(key, "1") };
            }
        }
    }
}
