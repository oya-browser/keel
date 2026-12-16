//! Coordinate gateway and relay test ports across processes, including separate temp directories.
//!
//! "Bind to port 0, read the number, let go" hands back a port the system gives to the next
//! thing that asks, and these suites run side by side with themselves: the project's gate, a
//! second checkout's agent and a repeat run can all be in this file at once. A gateway then
//! lost its port between being given it and binding it, or — worse — a test read another
//! run's listener as its own gateway's and failed an assertion about a port it never opened.
//!
//! Hold the matching loopback UDP port as a reservation for the life of the test process.
//! The gateway can still open and close TCP itself, so the tests observe its real listener.

use std::net::{Ipv4Addr, TcpListener, UdpSocket};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU16, Ordering};

// Stay below the usual ephemeral port ranges on Linux, macOS and Windows.
const FIRST: u16 = 20_000;
const SPAN: u16 = 10_000;
const PROCESS_STRIDE: u32 = 7919;

static HELD: Mutex<Vec<UdpSocket>> = Mutex::new(Vec::new());
static NEXT: AtomicU16 = AtomicU16::new(0);

/// Reserve before probing TCP so competing fixtures cannot both pass the availability check.
fn reserve(port: u16) -> std::io::Result<UdpSocket> {
    let addr = (Ipv4Addr::LOCALHOST, port);
    let reservation = UdpSocket::bind(addr)?;
    TcpListener::bind(addr)?;
    Ok(reservation)
}

/// Give each cooperating fixture its own port even while its TCP listener is closed.
pub fn free_port() -> u16 {
    let start = (std::process::id().wrapping_mul(PROCESS_STRIDE) % u32::from(SPAN)) as u16;
    let next = NEXT.fetch_add(1, Ordering::Relaxed) % SPAN;
    for offset in 0..SPAN {
        let port = FIRST + (start + next + offset) % SPAN;
        let Ok(reservation) = reserve(port) else {
            continue;
        };
        HELD.lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(reservation);
        if std::env::var_os("KEEL_TEST_PORTS").is_some() {
            eprintln!("PORT {port} pid {}", std::process::id());
        }
        return port;
    }
    panic!(
        "no available gateway test port in {FIRST}..{}",
        FIRST + SPAN
    );
}

#[test]
fn a_reserved_port_excludes_other_fixtures_but_allows_the_gateway_to_bind_tcp() {
    let port = free_port();
    assert!(reserve(port).is_err());
    let _gateway = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).expect("TCP remains available");
}

#[test]
fn an_existing_tcp_listener_prevents_a_reservation() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    assert!(reserve(listener.local_addr().unwrap().port()).is_err());
}
