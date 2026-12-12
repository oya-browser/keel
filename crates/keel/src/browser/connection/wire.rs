//! Authenticate the established connection before sending any operation or bearer.
//! A fresh HTTP/1 sender cannot silently reconnect or replay bytes on a different socket.
use super::{BUSY, CALL_WAIT, CONNECT_WAIT, Client, DENIED, UNCERTAIN, automatic::SCHEME};
use hyper::{Request, client::conn::http1, header};
use hyper_util::rt::TokioIo;
use reqwest::{Body, RequestBuilder, Response};
use tokio::{net::TcpStream, time::timeout};

const NONCE: &str = "oya-keel-challenge";
const HEX_LENGTH: usize = 64;
const REFUSED: &str = "Couldn’t verify the local Oya connection. No browser command was sent.";

pub(super) async fn send(client: &Client, builder: RequestBuilder) -> Result<Response, String> {
    let port = client.connection.url.port().ok_or(REFUSED)?;
    let stream = timeout(
        CONNECT_WAIT,
        TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)),
    )
    .await
    .map_err(|_| REFUSED)?
    .map_err(|_| REFUSED)?;
    let local = stream.local_addr().map_err(|_| REFUSED)?.port();
    let pid = client.connection.process;
    let verify = client.verify_peer;
    crate::serve::in_blocking(move || verify(port, local, pid)).await?;
    exchange(
        stream,
        builder,
        port,
        client.connection.authorization == SCHEME,
    )
    .await
}

async fn exchange(
    stream: TcpStream,
    builder: RequestBuilder,
    port: u16,
    signed: bool,
) -> Result<Response, String> {
    let (mut sender, connection) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|_| REFUSED)?;
    tokio::spawn(async move {
        let _ = timeout(CALL_WAIT, connection).await;
    });
    let host = format!("127.0.0.1:{port}");
    let mut request: Request<Body> = builder
        .header(header::HOST, &host)
        .build()
        .map_err(|_| REFUSED)?
        .try_into()
        .map_err(|_| REFUSED)?;
    *request.uri_mut() = hyper::Uri::from_static("/mcp");
    if signed {
        let nonce = challenge(&mut sender, &host).await?;
        request.headers_mut().insert(NONCE, nonce);
    }
    sender.ready().await.map_err(|_| REFUSED)?;
    let response = sender.send_request(request).await.map_err(|_| UNCERTAIN)?;
    Ok(Response::from(response.map(Body::wrap)))
}

/// A HEAD carries no session ID or arguments. Echo its one-use nonce only on this live sender.
async fn challenge(
    sender: &mut http1::SendRequest<Body>,
    host: &str,
) -> Result<header::HeaderValue, String> {
    let head = Request::head("/mcp")
        .header(header::HOST, host)
        .header(header::AUTHORIZATION, SCHEME)
        .body(Body::default())
        .map_err(|_| REFUSED)?;
    let response = sender.send_request(head).await.map_err(|_| REFUSED)?;
    if response.status() == hyper::StatusCode::SERVICE_UNAVAILABLE {
        return Err(BUSY.into());
    }
    if !response.status().is_success() {
        return Err(DENIED.into());
    }
    response
        .headers()
        .get(NONCE)
        .filter(|v| v.len() == HEX_LENGTH && v.as_bytes().iter().all(u8::is_ascii_hexdigit))
        .cloned()
        .ok_or_else(|| DENIED.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::HeaderMap, response::IntoResponse, routing::post};
    use serde_json::json;
    use tokio::net::TcpListener;

    /// The mock gives only a new signed handshake permission after rejecting an expired export.
    async fn answer(
        headers: HeaderMap,
        Json(msg): Json<serde_json::Value>,
    ) -> axum::response::Response {
        if headers["authorization"] == "Bearer fixture" {
            return hyper::StatusCode::UNAUTHORIZED.into_response();
        }
        assert_eq!(headers["authorization"], SCHEME);
        assert_eq!(headers[NONCE], "a".repeat(HEX_LENGTH));
        let tools = [
            "open_tab",
            "navigate",
            "switch_tab",
            "analyze_page",
            "click",
            "type",
            "press_key",
            "scroll",
            "go_back",
        ]
        .map(|name| json!({"name":name}));
        (
            [("Mcp-Session-Id", "session")],
            Json(json!({"id":msg["id"],"result":{"tools":tools}})),
        )
            .into_response()
    }

    #[tokio::test]
    async fn rejected_bearer_recovers_through_the_socket_challenge_before_any_tool_call() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = Client::fixture(
            format!("http://{}/mcp", listener.local_addr().unwrap())
                .parse()
                .unwrap(),
        );
        let app = Router::new().route(
            "/mcp",
            post(answer).head(|| async { [(NONCE, "a".repeat(HEX_LENGTH))] }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client.initialize().await.unwrap();
        assert_eq!(client.next, 4);
        assert!(client.supports("open_tab"));
        server.abort();
    }

    #[tokio::test]
    async fn a_replaced_socket_receives_no_http_bytes() {
        use tokio::io::AsyncReadExt;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = Client::fixture(
            format!("http://{}/mcp", listener.local_addr().unwrap())
                .parse()
                .unwrap(),
        );
        client.verify_peer = |_, _, _| Err("changed".into());
        assert_eq!(client.initialize().await.unwrap_err(), "changed");
        let (mut peer, _) = listener.accept().await.unwrap();
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    }
}
