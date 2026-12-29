//! Exercise phone recovery over HTTP, desktop events and a real PTY with offline CLI fixtures.
use super::*;
use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, Response, StatusCode};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};

const LIMIT: Duration = Duration::from_secs(20);
const CLOSE_LIMIT: Duration = Duration::from_secs(6);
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
if test -f stop-reading; then
  stty raw -echo
  trap '' INT
  printf 'blocked-%s\n' "$$"
  exec sleep 30
fi
stty -echo
printf 'fixture-ready-%s-%s\n' "${0##*/}" "$mode"
while read -r line; do
  if test "$line" = repaint; then
    printf '%131072s\n' repaint
  else
    printf 'received-%s\n' "$line"
  fi
done
"#;

struct Desktop(Child);
impl Drop for Desktop {
    fn drop(&mut self) {
        stop_daemon(&mut self.0);
    }
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Closing the window must still get an acknowledgment during a repaint.
async fn expect_close(socket: &mut Socket) {
    socket.close(None).await.unwrap();
    wait_for_close(socket).await;
}

/// Ignore titles and redraws, but require the server's Close within one deadline.
async fn wait_for_close(socket: &mut Socket) {
    timeout(CLOSE_LIMIT, async {
        while let Some(frame) = socket.next().await {
            if frame.expect("reading the terminal close reply").is_close() {
                return;
            }
        }
        panic!("terminal closed without acknowledging Close");
    })
    .await
    .expect("timed out waiting for the terminal close reply");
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
    // Only the fixture can emit this line. A PTY echo or a successful HTTP response
    // alone does not mean that Enter reached the end of the paste.
    let sent = post("term/send")
        .json(&json!({"lane":"one","text":"run the tests"}))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(sent["ok"], true);
    let mut received = String::new();
    while !received.contains('\n') {
        let frame = socket.next().await.unwrap().unwrap();
        if frame.is_binary() {
            received.push_str(&String::from_utf8_lossy(&frame.into_data()));
        }
    }
    assert_eq!(received.trim(), "received-\x1b[200~run the tests\x1b[201~");
    // Close during a redraw bigger than a PTY frame. The peer must still get its
    // acknowledgment even if another output frame has already been selected.
    socket.send("repaint\r".into()).await.unwrap();
    while !socket.next().await.unwrap().unwrap().is_binary() {}
    expect_close(&mut socket).await;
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

/// A blocked agent or installer reports its pid once it is ready for the force command.
async fn blocked_terminal(port: u16) -> (Socket, i32) {
    let mut url =
        format!("ws://127.0.0.1:{port}/api/term/ws?lane=blocked&agent=codex&session={SESSION}")
            .into_client_request()
            .unwrap();
    url.headers_mut().insert(
        "authorization",
        format!("Bearer {WINDOW_TOKEN}").parse().unwrap(),
    );
    let (mut socket, _) = connect_async(url).await.unwrap();
    let pid = timeout(LIMIT, async {
        let mut bytes = String::new();
        loop {
            let frame = socket.next().await.unwrap().unwrap();
            if frame.is_binary() {
                bytes.push_str(&String::from_utf8_lossy(&frame.into_data()));
                if let Some((_, pid)) = bytes.split_once("blocked-")
                    && let Some((pid, _)) = pid.split_once('\n')
                {
                    return pid.trim().parse::<i32>().unwrap();
                }
            }
        }
    })
    .await
    .unwrap();
    (socket, pid)
}

/// The WebSocket output must stay open for the server's reply, even before a PTY exists.
#[tokio::test]
async fn force_switch_cancels_an_offline_installer_before_pty_start() {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let port = free_port();
    let _desktop = desktop(repo.path(), home.path(), port);
    // The fixture's stub-bin leads PATH. Fail the version probe and replace the download
    // with a local process that sleeps until the installer's cancellation probe fires.
    let bin = repo.path().join("stub-bin");
    let curl = bin.join("curl");
    std::fs::write(&curl, "#!/bin/sh\necho blocked-$$ >&2\nexec sleep 30\n").unwrap();
    chmod_x(&curl);
    std::fs::write(bin.join("codex"), "#!/bin/sh\nexit 1\n").unwrap();
    let (mut socket, _) = blocked_terminal(port).await;
    socket.send("\0close,agent".into()).await.unwrap();
    wait_for_close(&mut socket).await;
}

/// A forced handoff waits for the owner to reap the agent before Chat may resume it.
#[tokio::test]
async fn force_switch_reaps_an_unresponsive_agent_before_server_close() {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    std::fs::write(repo.path().join("stop-reading"), "").unwrap();
    let port = free_port();
    let _desktop = desktop(repo.path(), home.path(), port);
    let (mut socket, pid) = blocked_terminal(port).await;
    socket.send("\x03\x03".into()).await.unwrap();
    socket.send("\0close,agent".into()).await.unwrap();
    wait_for_close(&mut socket).await;
    // Safety: signal zero checks that this fixture exited without signalling it.
    assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
}

/// A stuck PTY can fill its kernel buffer. Its owner still has to stop and reap it on close.
#[tokio::test]
async fn closing_a_terminal_reaps_a_child_that_stopped_reading_a_phone_paste() {
    const FULL_PASTE: usize = 64 * 1024;
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    std::fs::write(repo.path().join("stop-reading"), "").unwrap();
    let port = free_port();
    let _desktop = desktop(repo.path(), home.path(), port);
    let (mut socket, pid) = blocked_terminal(port).await;
    let reply = Client::builder()
        .no_proxy()
        .timeout(LIMIT)
        .build()
        .unwrap()
        .post(format!("http://127.0.0.1:{port}/api/term/send"))
        .bearer_auth(WINDOW_TOKEN)
        .json(&json!({"lane":"blocked","text":"x".repeat(FULL_PASTE)}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(reply["ok"], false);
    expect_close(&mut socket).await;
    timeout(CLOSE_LIMIT, async {
        // Safety: signal zero checks whether the test process still exists without signalling it.
        while unsafe { libc::kill(pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("nonreading child was left behind after terminal close");
}
