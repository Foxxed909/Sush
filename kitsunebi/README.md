# 狐火 Kitsunebi

A desktop runtime with Electron's reach on the system webview and a Rust core.
Working name; the plan is in [`../docs/FOXFIRE.md`](../docs/FOXFIRE.md).

**Status: M0.** One window, the system webview (WKWebView, WebView2,
WebKitGTK), app files over `kb://`, and a command bridge. Nothing else yet.

```sh
cargo build --release
target/release/kitsunebi run examples/hello          # open a folder as an app
target/release/kitsunebi run examples/hello --probe  # print launch time and memory, then quit
```

## The page API

`window.kitsunebi` is injected before any app script runs:

```js
const version = await kitsunebi.invoke('app.version')
const off = kitsunebi.on('test', payload => console.log(payload))
kitsunebi.ready()   // call once the first screen is drawn: the window is shown then
```

Built-in commands: `app.ready`, `app.version`, `app.quit`, `window.setTitle`,
`os.info`. An app adds its own in Rust:

```rust
kitsunebi_core::App::new("My app")
    .assets("./dist")
    .command("greet", |args, ctx| {
        ctx.emit("greeted", args.clone());
        Ok(serde_json::json!("hi"))
    })
    .run();
```

## Security

- App files are served only from the asset folder; `..` escapes are refused.
- Only the app's own pages (`kb://app/…`) may navigate the window or send
  commands. A remote page loaded by mistake can't reach Rust.

## Measured (M0, Linux, Xvfb, no GPU)

The same one-page app, total PSS of the whole process tree (shared pages
counted once):

| | Memory | First painted frame | Download |
|---|---|---|---|
| Electron 43 | ~210 MB | — | ~312 MB unpacked |
| Kitsunebi, WebKit defaults | ~272 MB | — | 0.8 MB binary |
| Kitsunebi, M0 defaults | **~157 MB** | ~720 ms | 0.8 MB binary |

Without a GPU, WebKitGTK composites on Mesa's software renderer, which costs
~115 MB. Kitsunebi turns compositing off when there is no `/dev/dri`
(override with `KITSUNEBI_GPU=1`). The binary needs the system WebKitGTK on
Linux; macOS and Windows already ship their webview.

Not yet measured: macOS, Windows, Linux with a real GPU. Launch time is slower
than Electron's here (~720 ms against ~200 ms for a warm Sush launch); finding
out why is part of M1.

## Known limits

- **Linux:** WebKitGTK does not load into a hidden window, so the window
  shows before the first frame there.
- `KITSUNEBI_DEBUG=1` logs navigation, file requests and commands.
