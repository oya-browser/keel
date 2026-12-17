//! Exercise phone recovery over HTTP, desktop events and a real PTY with offline CLI fixtures.
use super::*;
use futures_util::StreamExt;
use reqwest::{Client, Response, StatusCode};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};

const LIMIT: Duration = Duration::from_secs(20);
const SESSION: &str = "f389e097-fcb9-4522-a5fe-6fa637494f28";
const FIXTURE: &str = r#"#!/bin/sh
case "$1" in
  mcp) echo '[]'; exit 0 ;;
  auth|--version) exit 0 ;;
esac
mode=fresh
for arg in "$@"; do
  case "$arg" in --resume|resume) mode=resumed ;; esac
done
printf 'fixture-ready-%s-%s\n' "${0##*/}" "$mode"
while read -r line; do printf 'received-%s\n' "$line"; done
"#;

struct Desktop(Child);
impl Drop for Desktop {
    fn drop(&mut self) {
        stop_daemon(&mut self.0);
    }
}

fn desktop(repo: &std::path::Path, home: &std::path::Path, port: u16) -> Desktop {
    let (shell, _) = stub_agent(repo);
    let bin = repo.join("stub-bin");
    for name in ["codex", "claude"] {
        std::fs::write(bin.join(name), FIXTURE).unwrap();
        chmod_x(&bin.join(name));
    }
    let child = with_window_token(
        Command::new(env!("CARGO_BIN_EXE_keel"))
            .args(["serve", ".", "--no-open", "--port", &port.to_string()])
            .current_dir(repo)
            .env("SHELL", shell)
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("HOME", home)
            .env("KEEL_HOME", home)
            .env("KEEL_PERMISSIONS_DIR", home.join("permissions"))
            .env("CLAUDE_CONFIG_DIR", home.join("claude"))
            .env("CODEX_HOME", home.join("codex")),
    );
    let daemon = Desktop(child);
    wait_for_daemon(port);
    daemon
}

async fn event(stream: &mut Response, name: &str) -> Value {
    let mut text = String::new();
    while let Some(bytes) = stream.chunk().await.unwrap() {
        text.push_str(&String::from_utf8_lossy(&bytes));
        while let Some((record, rest)) = text.split_once("\n\n") {
            let data = record.lines().find_map(|s| s.strip_prefix("data: "));
            if record
                .lines()
                .any(|s| s.strip_prefix("event: ") == Some(name))
            {
                return serde_json::from_str(data.unwrap()).unwrap();
            }
            text = rest.into();
        }
    }
    panic!("event stream closed before {name}");
}

fn history(provider: &str, home: &std::path::Path, repo: &std::path::Path) {
    let path = repo.canonicalize().unwrap();
    let cwd = camino::Utf8Path::from_path(&path).unwrap();
    let dir = if provider == "claude" {
        home.join("claude/projects")
            .join(keel_workspace::project_key(cwd))
    } else {
        home.join("codex/sessions")
    };
    std::fs::create_dir_all(&dir).unwrap();
    let header = json!({"cwd":cwd, "sessionId":SESSION, "payload":{"cwd":cwd,"id":SESSION}});
    std::fs::write(dir.join(format!("{SESSION}.jsonl")), header.to_string()).unwrap();
}

async fn exercise(provider: &str, known: bool) {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    if known {
        history(provider, home.path(), repo.path());
    }
    let port = free_port();
    let _desktop = desktop(repo.path(), home.path(), port);
    let client = Client::builder().no_proxy().timeout(LIMIT).build().unwrap();
    let base = format!("http://127.0.0.1:{port}/api");
    let request =
        json!({"lane":"one","provider":provider,"known":known,"session":SESSION,"wt":null});
    let watch = || {
        client
            .get(format!("{base}/term/watch?lane=one"))
            .bearer_auth(WINDOW_TOKEN)
    };
    let post = |path: &str| {
        client
            .post(format!("{base}/{path}"))
            .bearer_auth(WINDOW_TOKEN)
    };
    let lanes = json!([{"id":"one","agent":provider,"interface":"terminal","session":SESSION,"known":known}]);
    post("lanes")
        .json(&lanes)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let list = client
        .get(format!("{base}/lanes"))
        .bearer_auth(WINDOW_TOKEN)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(list[0]["can_open_terminal"], true);
    assert_eq!(watch().send().await.unwrap().status(), StatusCode::CONFLICT);
    let mut events = client
        .get(format!("{base}/events"))
        .bearer_auth(WINDOW_TOKEN)
        .send()
        .await
        .unwrap();
    let mut stale = request.clone();
    stale["known"] = json!(!known);
    assert_eq!(
        post("term/open")
            .json(&stale)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let first = tokio::spawn(post("term/open").json(&request).send());
    assert_eq!(
        event(&mut events, "terminal.open").await["data"]["target"],
        request
    );
    let mut url =
        format!("ws://127.0.0.1:{port}/api/term/ws?lane=one&agent={provider}&session={SESSION}&resume={known}")
            .into_client_request()
            .unwrap();
    url.headers_mut().insert(
        "authorization",
        format!("Bearer {WINDOW_TOKEN}").parse().unwrap(),
    );
    let (mut socket, _) = connect_async(url).await.unwrap();
    let response = first.await.unwrap().unwrap().error_for_status().unwrap();
    assert_eq!(response.json::<Value>().await.unwrap()["lane"], "one");
    let mut watch = watch().send().await.unwrap().error_for_status().unwrap();
    assert!(event(&mut watch, "size").await["cols"].is_number());
    let mut output = String::new();
    let mode = if known { "resumed" } else { "fresh" };
    let ready = format!("fixture-ready-{provider}-{mode}");
    while let Some(frame) = socket.next().await {
        let frame = frame.unwrap();
        if frame.is_binary() {
            output.push_str(&String::from_utf8_lossy(&frame.into_data()));
        }
        if output.contains(&ready) {
            break;
        }
    }
    assert!(output.contains(&ready));
    assert!(!output.contains("received-"));
    socket.close(None).await.unwrap();
    // A fresh CLI registered its task but produced no history. Do not offer to start over.
    let after = client
        .get(format!("{base}/lanes"))
        .bearer_auth(WINDOW_TOKEN)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(after[0]["can_open_terminal"], known);
}

#[tokio::test]
async fn an_explicit_phone_request_restores_the_published_agent_without_typing() {
    for agent in ["claude", "codex"] {
        for known in [false, true] {
            timeout(LIMIT, exercise(agent, known))
                .await
                .unwrap_or_else(|_| panic!("{agent} terminal did not open, known={known}"));
        }
    }
}
