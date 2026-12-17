//! Exercise consent across the real parent pipe while both CLIs are offline stand-ins.
use super::{chmod_x, curl_stream, stubbed_project_output};
use std::io::{BufRead, BufReader, Write};
use std::process::Stdio;
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(5);
const CLAUDE: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"one","name":"Bash"},{"type":"tool_use","id":"one","name":"Bash"}]}}"#;
const CODEX: &str = r#"{"type":"item.completed","item":{"type":"command_execution","id":"two","command":"sensitive"}}"#;

fn run(port: u16, provider: &str, lane: &str) {
    let stream = curl_stream(&format!(
        "http://127.0.0.1:{port}/api/chat?provider={provider}&mode=plan&lane={lane}&prompt=private"
    ));
    assert!(stream.contains("event: done\ndata: 0"), "{stream}");
}

#[test]
fn real_daemon_keeps_consent_out_of_cli_messages_and_exits_on_parent_eof() {
    let (repo, port, mut child, _) = stubbed_project_output(Stdio::piped());
    for (name, data) in [("claude", CLAUDE), ("codex", CODEX)] {
        let bin = repo.path().join("stub-bin").join(name);
        let script = format!(
            r#"#!/bin/sh
if [ "$1" = mcp ]; then printf '[]\n'; exit 0; fi
printf '%s\n' '{data}'
"#
        );
        std::fs::write(&bin, script).unwrap();
        chmod_x(&bin);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        for frame in BufReader::new(stdout).lines().map_while(Result::ok) {
            if frame.starts_with("keel-activity ") {
                tx.send(frame).unwrap()
            }
        }
    });
    run(port, "claude", "before");
    let mut control = child.stdin.take().unwrap();
    writeln!(control, "keel-activity 1").unwrap();
    for (name, end) in [
        ("claude", "keel-activity 1 0 1 1"),
        ("codex", "keel-activity 1 0 2 2"),
    ] {
        run(port, name, name);
        loop {
            let frame = rx.recv_timeout(WAIT).unwrap();
            assert!(
                frame
                    .split_whitespace()
                    .skip(1)
                    .all(|field| field.parse::<u64>().is_ok())
            );
            if frame.starts_with(&format!("{end} ")) {
                break;
            }
        }
    }
    writeln!(control, "keel-activity 0").unwrap();
    run(port, "codex", "after");
    drop(control);
    assert_eq!(
        rx.recv_timeout(WAIT),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    );
    reader.join().unwrap();
    assert!(child.wait().unwrap().success());
}
