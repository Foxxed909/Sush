//! Launch probe: time to the first painted frame and the memory of the whole
//! process tree (the app plus the webview's own processes). Memory is PSS:
//! shared pages are split between the processes that map them, so libraries
//! are not counted once per process as RSS does.

use std::time::Duration;

pub fn report(ready: Duration) {
    // Let the webview finish settling before reading memory.
    std::thread::sleep(Duration::from_millis(1500));
    let (processes, rss_kb) = tree_rss(std::process::id());
    println!(
        "{}",
        serde_json::json!({
            "readyMs": ready.as_millis(),
            "processes": processes,
            "totalPssMB": rss_kb.map(|kb| (kb as f64 / 1024.0).round()),
        })
    );
}

#[cfg(target_os = "linux")]
fn tree_rss(root: u32) -> (usize, Option<u64>) {
    use std::collections::HashMap;
    let mut parent: HashMap<u32, u32> = HashMap::new();
    let mut pids = Vec::new();
    for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let Ok(status) = std::fs::read_to_string(entry.path().join("status")) else {
            continue;
        };
        if let Some(ppid) = status.lines().find_map(|l| l.strip_prefix("PPid:")) {
            parent.insert(pid, ppid.trim().parse().unwrap_or(0));
            pids.push(pid);
        }
    }
    let pss = |pid: u32| -> u64 {
        std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup"))
            .ok()
            .and_then(|t| {
                t.lines()
                    .find_map(|l| l.strip_prefix("Pss:"))
                    .map(|v| v.trim().trim_end_matches("kB").trim().parse().unwrap_or(0))
            })
            .unwrap_or(0)
    };
    let in_tree = |mut pid: u32| loop {
        if pid == root {
            return true;
        }
        match parent.get(&pid) {
            Some(&p) if p != 0 && p != pid => pid = p,
            _ => return false,
        }
    };
    let members: Vec<u32> = pids.into_iter().filter(|&p| in_tree(p)).collect();
    (members.len(), Some(members.iter().map(|&p| pss(p)).sum()))
}

#[cfg(not(target_os = "linux"))]
fn tree_rss(_root: u32) -> (usize, Option<u64>) {
    (1, None)
}
