//! `kitsunebi run <dir> [--title T] [--probe]`: open a folder as an app.

use serde_json::json;

fn main() {
    let mut args = std::env::args().skip(1);
    let usage = "usage: kitsunebi run <dir> [--title <title>] [--probe]";
    if args.next().as_deref() != Some("run") {
        eprintln!("{usage}");
        std::process::exit(2);
    }
    let mut dir = None;
    let mut title = String::from("Kitsunebi");
    let mut probe = false;
    while let Some(a) = args.next() {
        match a.as_str() {
            "--probe" => probe = true,
            "--title" => title = args.next().unwrap_or(title),
            "-h" | "--help" => {
                println!("{usage}");
                return;
            }
            _ => dir = Some(a),
        }
    }
    let Some(dir) = dir else {
        eprintln!("{usage}");
        std::process::exit(2);
    };
    kitsunebi_core::App::new(title)
        .assets(dir)
        .probe(probe)
        .command("echo", |args, _ctx| Ok(json!({ "echo": args })))
        .command("app.emitTest", |args, ctx| {
            ctx.emit("test", args);
            Ok(json!(true))
        })
        .run()
}
