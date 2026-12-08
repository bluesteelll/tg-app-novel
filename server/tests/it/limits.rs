//! R6 `ops-hardening` through the production router: the global backstop limiter (per user for the authenticated
//! routes, per client address for `/api/auth`, `/api/health` and `/api/privacy`), the webhook outside it, the
//! request id, and the metrics surface.
//!
//! Every state here carries a limiter of [`WINDOW_MAX`] requests per [`WINDOW_SECS`] seconds - per user and per
//! client address - so a window can be exhausted inside one test; production's own numbers are a backstop that must
//! not trip on the existing suites or on the e2e. Every request carries a `ConnectInfo` peer: the production wiring
//! gets it from `into_make_service_with_connect_info`, and without one there is no per-IP key at all.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE};
use axum::http::{Method, Request, StatusCode};
use server::AppState;
use server::api::{client_addr, limits, request_id as request_id_api};
use server::clock::FixedClock;

use crate::catalog::{T0, bearer, state_with_users};
use crate::common;

/// The requests one window allows, per user and per client address.
const WINDOW_MAX: usize = 10;
/// The window's length, in seconds.
const WINDOW_SECS: i64 = 60;

/// The first player.
const A: i64 = 6_000_000_101;
/// The second player.
const B: i64 = 6_000_000_102;

/// The client of the untrusted requests: outside every trusted range.
const CLIENT: &str = "203.0.113.7";
/// A second client address, the one a spoofed or forwarded header names.
const OTHER_CLIENT: &str = "203.0.113.8";
/// The proxy the app sees as its socket peer.
const PROXY: &str = "127.0.0.1";

fn report(failures: &[String]) {
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// A socket address of `ip` on an ephemeral port.
fn socket(ip: &str) -> SocketAddr {
    format!("{ip}:51000").parse().unwrap()
}

fn body_text(reply: &common::Reply) -> String {
    String::from_utf8_lossy(&reply.body).into_owned()
}

/// A header of `reply` as text (`None` when absent or not visible ASCII).
fn header<'a>(reply: &'a common::Reply, name: &str) -> Option<&'a str> {
    reply.headers.get(name).and_then(|v| v.to_str().ok())
}

/// The session token of `user` at the state's clock, without the `Bearer ` scheme.
fn bearer_of(st: &AppState, user: i64) -> String {
    bearer(st, user).trim_start_matches("Bearer ").to_owned()
}

/// A state at `T0` whose users are `users` and whose limiter is [`WINDOW_MAX`] per [`WINDOW_SECS`].
async fn state(users: &[i64]) -> (AppState, common::TestDb) {
    let (st, db) = state_with_users(users).await;
    let st = st.with_limits(limits::Limits::new(
        WINDOW_MAX,
        WINDOW_SECS,
        WINDOW_MAX,
        WINDOW_SECS,
    ));
    (st, db)
}

/// `method path` through the production router, as `user` (a token at the state's clock) or without a token, from
/// the socket peer `peer` (`None`: no `ConnectInfo`, so no per-IP key), with `forwarded` as
/// `X-Forwarded-For` and `id` as `x-request-id` when given.
async fn send(
    st: &AppState,
    method: Method,
    path: &str,
    user: Option<i64>,
    peer: Option<SocketAddr>,
    forwarded: Option<&str>,
    id: Option<&str>,
) -> common::Reply {
    let mut req = Request::builder().method(method).uri(path);
    if let Some(user) = user {
        req = req.header(AUTHORIZATION, bearer(st, user));
    }
    if let Some(forwarded) = forwarded {
        req = req.header("x-forwarded-for", forwarded);
    }
    if let Some(id) = id {
        req = req.header(request_id_api::REQUEST_ID_HEADER, id);
    }
    let mut req = req.body(Body::empty()).unwrap();
    if let Some(peer) = peer {
        req.extensions_mut().insert(ConnectInfo(peer));
    }
    common::call(st, req).await
}

/// `None` when `reply` is 429 `{"error":"rate_limited"}` with `Retry-After: want`, else the failure line.
fn rate_limited(case: &str, reply: &common::Reply, want_retry: &str) -> Option<String> {
    let retry = header(reply, "retry-after");
    let text = body_text(reply);
    (reply.status != StatusCode::TOO_MANY_REQUESTS
        || text != r#"{"error":"rate_limited"}"#
        || retry != Some(want_retry))
    .then(|| {
        format!(
            "{case}: expected 429 {{\"error\":\"rate_limited\"}} with Retry-After {want_retry}, got {} {text} {retry:?}",
            reply.status.as_u16()
        )
    })
}

/// The global window is a backstop over the per-endpoint ones: ten requests of one user answer as they always did,
/// the eleventh is 429 `rate_limited` with `Retry-After` naming when the oldest take leaves the window, and once
/// it has left a slot is free again.
#[tokio::test]
async fn the_eleventh_request_in_the_window_is_429_with_retry_after() {
    let (st, _db) = state(&[A]).await;
    let mut failures = Vec::new();
    for i in 1..=WINDOW_MAX {
        let reply = send(
            &st,
            Method::GET,
            "/api/entitlements",
            Some(A),
            Some(socket(CLIENT)),
            None,
            None,
        )
        .await;
        if reply.status != StatusCode::OK {
            failures.push(format!(
                "request {i} of {WINDOW_MAX}: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    let eleventh = send(
        &st,
        Method::GET,
        "/api/entitlements",
        Some(A),
        Some(socket(CLIENT)),
        None,
        None,
    )
    .await;
    failures.extend(rate_limited(
        "the eleventh request",
        &eleventh,
        &WINDOW_SECS.to_string(),
    ));
    let later = st
        .clone()
        .with_clock(Arc::new(FixedClock(T0 + WINDOW_SECS)));
    let after = send(
        &later,
        Method::GET,
        "/api/entitlements",
        Some(A),
        Some(socket(CLIENT)),
        None,
        None,
    )
    .await;
    if after.status != StatusCode::OK {
        failures.push(format!(
            "at T0 + {WINDOW_SECS}: expected 200, got {} {}",
            after.status.as_u16(),
            body_text(&after)
        ));
    }
    report(&failures);
}

/// Telegram's redeliveries would pile up and the webhook could be disabled, so the webhook route is never limited:
/// with the same peer's `/api/health` window already spent, thirty webhook updates from that peer are answered as
/// the webhook answers them, never 429.
#[tokio::test]
async fn the_webhook_route_is_never_limited() {
    let (st, _db) = state(&[A]).await;
    let mut failures = Vec::new();
    for i in 1..=WINDOW_MAX {
        let reply = send(
            &st,
            Method::GET,
            "/api/health",
            None,
            Some(socket(CLIENT)),
            None,
            None,
        )
        .await;
        if reply.status != StatusCode::OK {
            failures.push(format!(
                "health {i}: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    let spent = send(
        &st,
        Method::GET,
        "/api/health",
        None,
        Some(socket(CLIENT)),
        None,
        None,
    )
    .await;
    failures.extend(rate_limited(
        "the eleventh health request",
        &spent,
        &WINDOW_SECS.to_string(),
    ));
    let secret = st.cfg.webhook_secret.clone();
    for i in 1..=(3 * WINDOW_MAX) {
        let mut req = Request::post("/telegram/webhook")
            .header(CONTENT_TYPE, "application/json")
            .header("x-telegram-bot-api-secret-token", secret.as_str())
            .body(Body::from(format!(r#"{{"update_id":{i}}}"#)))
            .unwrap();
        req.extensions_mut().insert(ConnectInfo(socket(CLIENT)));
        let reply = common::call(&st, req).await;
        if reply.status == StatusCode::TOO_MANY_REQUESTS {
            failures.push(format!(
                "webhook update {i}: expected never 429, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
        if i == 1 && reply.status != StatusCode::OK {
            failures.push(format!(
                "webhook update 1: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    report(&failures);
}

/// Two players behind one address do not share a window: A spends the window, B - from the same socket peer - is
/// still answered. A limiter keying an authenticated route on the address would refuse B.
#[tokio::test]
async fn two_users_do_not_share_a_window() {
    let (st, _db) = state(&[A, B]).await;
    let mut failures = Vec::new();
    for i in 1..=WINDOW_MAX {
        let reply = send(
            &st,
            Method::GET,
            "/api/entitlements",
            Some(A),
            Some(socket(CLIENT)),
            None,
            None,
        )
        .await;
        if reply.status != StatusCode::OK {
            failures.push(format!(
                "A's request {i}: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    let a = send(
        &st,
        Method::GET,
        "/api/entitlements",
        Some(A),
        Some(socket(CLIENT)),
        None,
        None,
    )
    .await;
    failures.extend(rate_limited(
        "A's eleventh request",
        &a,
        &WINDOW_SECS.to_string(),
    ));
    let b = send(
        &st,
        Method::GET,
        "/api/entitlements",
        Some(B),
        Some(socket(CLIENT)),
        None,
        None,
    )
    .await;
    if b.status != StatusCode::OK {
        failures.push(format!(
            "B from the same peer: expected 200, got {} {}",
            b.status.as_u16(),
            body_text(&b)
        ));
    }
    report(&failures);
}

/// A configured proxy range excludes this socket peer. Changing the forwarded address leaves its window spent.
#[tokio::test]
async fn a_spoofed_x_forwarded_for_from_an_untrusted_peer_is_ignored() {
    let (st, _db) = state(&[A]).await;
    let st = st.with_trusted_proxies(vec![client_addr::Cidr::parse("127.0.0.1/32").unwrap()]);
    let mut failures = Vec::new();
    for i in 1..=WINDOW_MAX {
        let reply = send(
            &st,
            Method::GET,
            "/api/health",
            None,
            Some(socket(CLIENT)),
            Some(OTHER_CLIENT),
            None,
        )
        .await;
        if reply.status != StatusCode::OK {
            failures.push(format!(
                "request {i} with a spoofed header: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    let spoofed = send(
        &st,
        Method::GET,
        "/api/health",
        None,
        Some(socket(CLIENT)),
        Some("192.0.2.19"),
        None,
    )
    .await;
    failures.extend(rate_limited(
        "the eleventh request of the untrusted peer",
        &spoofed,
        &WINDOW_SECS.to_string(),
    ));
    report(&failures);
}

/// Behind the trusted proxy the forwarded element is the key: two players arriving through `127.0.0.1` with different
/// `X-Forwarded-For` values have windows of their own. A limiter keying on the socket peer would refuse the second.
#[tokio::test]
async fn two_players_behind_the_trusted_proxy_do_not_share_a_window() {
    let (st, _db) = state(&[A]).await;
    let st = st.with_trusted_proxies(vec![client_addr::Cidr::parse("127.0.0.1/32").unwrap()]);
    let mut failures = Vec::new();
    for i in 1..=WINDOW_MAX {
        let reply = send(
            &st,
            Method::GET,
            "/api/health",
            None,
            Some(socket(PROXY)),
            Some(CLIENT),
            None,
        )
        .await;
        if reply.status != StatusCode::OK {
            failures.push(format!(
                "player 1's request {i}: expected 200, got {} {}",
                reply.status.as_u16(),
                body_text(&reply)
            ));
        }
    }
    let first = send(
        &st,
        Method::GET,
        "/api/health",
        None,
        Some(socket(PROXY)),
        Some(CLIENT),
        None,
    )
    .await;
    failures.extend(rate_limited(
        "player 1's eleventh request",
        &first,
        &WINDOW_SECS.to_string(),
    ));
    let second = send(
        &st,
        Method::GET,
        "/api/health",
        None,
        Some(socket(PROXY)),
        Some(OTHER_CLIENT),
        None,
    )
    .await;
    if second.status != StatusCode::OK {
        failures.push(format!(
            "player 2 behind the same proxy: expected 200, got {} {}",
            second.status.as_u16(),
            body_text(&second)
        ));
    }
    report(&failures);
}

mod request_id {
    use std::collections::{BTreeMap, BTreeSet};
    use std::fmt::Debug;
    use std::sync::mpsc::{Sender, channel};

    use axum::http::{Method, StatusCode};
    use server::api::request_id as request_id_api;
    use tracing::field::Field;
    use tracing::instrument::WithSubscriber;
    use tracing::span::{Attributes, Id};
    use tracing_subscriber::layer::{Context, SubscriberExt};
    use tracing_subscriber::{Layer, Registry};

    use super::{A, CLIENT, bearer_of, header, report, send, socket, state};

    struct RequestSpanFields(Sender<BTreeMap<&'static str, String>>);

    impl Layer<Registry> for RequestSpanFields {
        fn on_new_span(&self, attrs: &Attributes<'_>, _: &Id, _: Context<'_, Registry>) {
            if attrs.metadata().name() == "request"
                && attrs.metadata().target() == "server::api::request_id"
            {
                let mut fields = BTreeMap::new();
                attrs.record(&mut |field: &Field, value: &dyn Debug| {
                    fields.insert(field.name(), format!("{value:?}"));
                });
                self.0.send(fields).unwrap();
            }
        }
    }

    /// Repeated client ids still yield distinct server spans. Only the no-store response exposes the trace.
    #[tokio::test]
    async fn server_trace_ids_correlate_logs_without_personalizing_the_cached_policy() {
        let (st, _db) = state(&[]).await;
        let (tx, rx) = channel();
        let subscriber = tracing::Dispatch::new(Registry::default().with(RequestSpanFields(tx)));
        let mut traces = BTreeSet::new();
        let client_id = "reader-session-test";
        for path in ["/api/health", "/api/health", "/api/privacy"] {
            let reply = send(
                &st,
                Method::GET,
                path,
                None,
                Some(socket(CLIENT)),
                None,
                Some(client_id),
            )
            .with_subscriber(subscriber.clone())
            .await;
            assert_eq!(reply.status, StatusCode::OK);
            let fields = rx.try_recv().expect("a request span");
            assert!(fields.values().all(|value| !value.contains(client_id)));
            let trace = fields.get("trace_id").expect("server trace id on the span");
            assert_eq!(trace.len(), 32);
            assert!(
                trace
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            );
            assert!(
                traces.insert(trace.clone()),
                "each request needs its own trace"
            );
            if path == "/api/privacy" {
                assert_eq!(header(&reply, "cache-control"), Some("public, max-age=300"));
                assert!(!reply.headers.contains_key("x-request-id"));
                assert!(!reply.headers.contains_key("x-trace-id"));
            } else {
                assert_eq!(header(&reply, "cache-control"), Some("no-store"));
                assert_eq!(header(&reply, "x-request-id"), Some(client_id));
                assert_eq!(header(&reply, "x-trace-id"), Some(trace.as_str()));
            }
        }
    }

    /// A well-formed inbound `x-request-id` is answered with itself, on an authenticated answer, on a 401 and on a
    /// per-IP route alike.
    #[tokio::test]
    async fn a_response_carries_the_id_it_was_given() {
        let (st, _db) = state(&[A]).await;
        let mut failures = Vec::new();
        for (case, path, user, id) in [
            (
                "an authenticated answer",
                "/api/entitlements",
                Some(A),
                "r6-given-1",
            ),
            (
                "an unauthenticated answer",
                "/api/entitlements",
                None,
                "r6-given-2",
            ),
            ("a per-IP route", "/api/health", None, "R6.Given_3"),
        ] {
            let reply = send(
                &st,
                Method::GET,
                path,
                user,
                Some(socket(CLIENT)),
                None,
                Some(id),
            )
            .await;
            let got = header(&reply, request_id_api::REQUEST_ID_HEADER);
            if got != Some(id) {
                failures.push(format!(
                    "{case}: expected x-request-id {id}, got {got:?} ({} {})",
                    reply.status.as_u16(),
                    String::from_utf8_lossy(&reply.body)
                ));
            }
        }
        report(&failures);
    }

    /// An inbound id that is not well formed - a session token, a value with a space, one longer than the limit, an
    /// empty one - is replaced by a generated id and never echoed.
    #[tokio::test]
    async fn a_malformed_inbound_id_is_replaced_not_echoed() {
        let (st, _db) = state(&[A]).await;
        let token = bearer_of(&st, A);
        let long = "x".repeat(65);
        let mut failures = Vec::new();
        for bad in [
            Some(token.as_str()),
            Some("not a valid id"),
            Some(long.as_str()),
            Some(""),
            None,
        ] {
            let reply = send(
                &st,
                Method::GET,
                "/api/health",
                None,
                Some(socket(CLIENT)),
                None,
                bad,
            )
            .await;
            let got = header(&reply, request_id_api::REQUEST_ID_HEADER).unwrap_or_default();
            if Some(got) == bad {
                failures.push(format!("the malformed id {bad:?} was echoed"));
            }
            if header(&reply, "x-trace-id") != Some(got) {
                failures.push("the generated request id differs from the trace id".into());
            }
            if !request_id_api::is_well_formed(got) {
                failures.push(format!(
                    "the malformed id {bad:?} was replaced by {got:?}, which is not well formed"
                ));
            }
        }
        report(&failures);
    }
}

mod metrics {
    use axum::http::Method;

    use super::{A, CLIENT, bearer_of, report, send, socket, state};

    /// No metric carries a player id, a charge id or a token: the labels are the route TEMPLATE and the status. A
    /// path holding the player's id and an order id, and a request whose `x-request-id` carries the session token,
    /// leave none of the three in the exposition; and the metrics are not on `/api`.
    #[tokio::test]
    async fn no_metric_carries_a_player_id_a_charge_id_or_a_token() {
        let (st, _db) = state(&[A]).await;
        let token = bearer_of(&st, A);
        let charge = format!("ch_{A}");
        for path in [
            format!("/api/friends/{A}/profile"),
            format!("/api/orders/{charge}"),
            "/api/health".to_owned(),
        ] {
            send(
                &st,
                Method::GET,
                &path,
                Some(A),
                Some(socket(CLIENT)),
                None,
                Some(token.as_str()),
            )
            .await;
        }
        let text = st.metrics.exposition();
        let mut failures = Vec::new();
        for forbidden in [A.to_string(), charge.clone(), token.clone()] {
            if text.contains(&forbidden) {
                failures.push(format!("the exposition carries {forbidden:?}: {text}"));
            }
        }
        // Not vacuous: the counters are there, labelled by the route template and the status.
        for want in [
            "novel_http_requests_total",
            "route=",
            "status=",
            "route=\"/api/health\"",
            "{handle}",
            "{order_id}",
        ] {
            if !text.contains(want) {
                failures.push(format!("the exposition lacks {want:?}: {text}"));
            }
        }
        // The surface is loopback-only: `/api` has no metrics route.
        let reply = send(
            &st,
            Method::GET,
            "/api/metrics",
            None,
            Some(socket(CLIENT)),
            None,
            None,
        )
        .await;
        if reply.status.as_u16() != 404 {
            failures.push(format!(
                "GET /api/metrics: expected 404, got {}",
                reply.status.as_u16()
            ));
        }
        report(&failures);
    }
}
