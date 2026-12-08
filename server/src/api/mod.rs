//! The `/api` routes.

pub mod auth;
pub mod cards;
pub mod client_addr;
pub mod content;
pub mod dto;
pub mod entitlements;
pub mod gifts;
pub mod legal;
pub mod limits;
pub mod orders;
pub mod puzzles;
pub mod request_id;
pub mod saves;
pub mod share;
pub mod social;
pub mod static_files;
pub mod stats;
pub mod wallet;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use axum::Router;
use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, MatchedPath, Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{Extensions, HeaderName, HeaderValue, StatusCode};
use axum::middleware::{Next, from_fn, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::AppState;
use crate::api::static_files::{BUILD_ID_HEADER, BuildId};
use crate::error::ApiError;

/// The body limit of every `/api` route that sets none of its own (PP "HTTP API": saves raise theirs to 300 KB).
pub const DEFAULT_BODY_LIMIT: usize = 16 * 1024;

/// The body limit of `/api/saves/{storyId}/{slot}`: a save body of up to [`saves::MAX_SAVE_BODY_BYTES`] plus its JSON
/// envelope and string escapes.
pub const SAVE_REQUEST_LIMIT: usize = 300 * 1024;

/// The label of a request no route matched. A route template never holds a path value, so no label can carry one.
pub const UNMATCHED_ROUTE: &str = "<unmatched>";

/// The upper bounds of the request-duration histogram, in seconds.
pub const DURATION_BUCKETS_SECS: [f64; 11] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0,
];

/// The route template the router matched (`/api/saves/{story_id}/{slot}`), or `None` when no route matched. The
/// template, never the concrete path: a path can hold a story id, a handle or an order id.
pub fn matched_route(extensions: &Extensions) -> Option<&str> {
    extensions.get::<MatchedPath>().map(MatchedPath::as_str)
}

/// The `/api` router: bodies up to [`DEFAULT_BODY_LIMIT`] (axum's own default is 2 MB), `Cache-Control: no-store` on
/// every response unless a route set its own (paid content's `private, no-store`), and with `build_id` (the served
/// `STATIC_DIR`'s) `x-build-id` on every response of every route, its 4xx, 405 and 413 included (LBI D3): an open page
/// of another build learns of the deploy from whichever call it makes next. An unknown `/api/*` path is answered
/// outside this router (no route matched), without it.
///
/// The limiter, the counters and the request id are layers too, applied here: the last layer applied is the
/// outermost, so the limiter answers its 429 inside `DefaultBodyLimit` and the two header layers - the 429 still
/// carries `Cache-Control: no-store` and `x-build-id` - and the request id wraps the limiter, so a 429 carries it as
/// well. All three are inside this router, which the webhook is not (S-R6a).
pub fn router(build_id: Option<&BuildId>, state: AppState) -> Router<AppState> {
    // `Router::layer` wraps only the routes that exist when it is called, so routes are added in `routes()` and the
    // layers are applied here, after all of them.
    let api = routes()
        .layer(from_fn_with_state(state.clone(), limits::layer))
        .layer(from_fn_with_state(state.clone(), metrics_layer))
        .layer(from_fn(request_id::layer))
        .layer(DefaultBodyLimit::max(DEFAULT_BODY_LIMIT))
        .layer(SetResponseHeaderLayer::if_not_present(
            CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));
    match build_id {
        Some(id) => api.layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static(BUILD_ID_HEADER),
            id.header_value(),
        )),
        None => api,
    }
}

/// Every `/api` route. Add new routes here, never after the layer in `router()`.
fn routes() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/auth", post(auth::post_auth))
        .route("/entitlements", get(entitlements::get_entitlements))
        .route("/chapters/{chapter_id}", get(content::get_chapter))
        .route("/chapters/{chapter_id}/values", get(puzzles::get_values))
        .route("/assets/{file}", get(content::get_asset))
        .route("/saves", get(saves::list_saves))
        // A route's own limit runs inside the router-wide default and overrides it.
        .route(
            "/saves/{story_id}/{slot}",
            get(saves::get_save)
                .put(saves::put_save)
                .layer(DefaultBodyLimit::max(SAVE_REQUEST_LIMIT)),
        )
        .route("/puzzles/{puzzle_id}", get(puzzles::get_status))
        .route("/puzzles/{puzzle_id}/attempts", post(puzzles::post_attempt))
        .route("/puzzles/{puzzle_id}/restart", post(puzzles::post_restart))
        .route(
            "/puzzles/{puzzle_id}/hints/{tier}",
            post(puzzles::post_hint),
        )
        .route("/invoices", post(orders::post_invoice))
        .route("/orders/{order_id}", get(orders::get_order))
        .route("/stats", get(stats::get_stats))
        .route("/stats/events", post(stats::post_events))
        .route("/stories/{story_id}/card", post(cards::post_card))
        .route("/wallet", get(wallet::get_wallet))
        .route("/gifts", post(gifts::post_gift))
        .route("/invites/{code}", get(social::get_invite))
        .route("/invites/{code}/request", post(social::post_invite_request))
        .route("/social", get(social::get_social))
        .route(
            "/friends/requests/{handle}/accept",
            post(social::post_accept),
        )
        .route("/friends/{handle}", delete(social::delete_friend))
        .route("/friends/{handle}/profile", get(social::get_friend_profile))
        .route("/invite/rotate", post(social::post_rotate))
        .route("/consents/friends_profile", put(social::put_consent))
        .route("/share", post(share::post_share))
        .merge(legal::routes())
}

/// `GET /api/health`: no auth, no database; `ok` as `text/plain`.
async fn health() -> &'static str {
    "ok"
}

/// A JSON body the extractor refused: over the body limit is 413 `payload_too_large`; anything else (not JSON, a
/// missing field, a wrong content type) is 400 `bad_request`, not axum's own 415 / 422 text. Public so `server-dev`'s
/// JSON routes answer a bad body the same way.
pub fn body_rejection(e: JsonRejection) -> ApiError {
    if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::PayloadTooLarge
    } else {
        ApiError::BadRequest("request body is not the expected JSON")
    }
}

/// The metrics registry: one counter and one duration histogram per route template and status. No player id, no
/// charge id, no token (S-R6b): the route label is the matched template and the status is a number, so no label can
/// hold a value a client sent.
pub struct Metrics {
    /// The series by `(route, status)`, in a stable order.
    series: Mutex<BTreeMap<(String, u16), Series>>,
}

/// One `(route, status)` series.
struct Series {
    /// The requests answered.
    count: u64,
    /// The cumulative count of each [`DURATION_BUCKETS_SECS`] bound.
    buckets: [u64; DURATION_BUCKETS_SECS.len()],
    /// The summed duration, in seconds.
    sum: f64,
}

impl Default for Metrics {
    fn default() -> Metrics {
        Metrics {
            series: Mutex::new(BTreeMap::new()),
        }
    }
}

impl Metrics {
    /// An empty registry.
    pub fn new() -> Metrics {
        Metrics::default()
    }

    /// Records one answer of `route` with `status`, `seconds` after the request arrived.
    pub fn record(&self, route: &str, status: u16, seconds: f64) {
        let mut series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        let series = series.entry((route.to_owned(), status)).or_insert(Series {
            count: 0,
            buckets: [0; DURATION_BUCKETS_SECS.len()],
            sum: 0.0,
        });
        series.count += 1;
        series.sum += seconds;
        for (bucket, bound) in series.buckets.iter_mut().zip(DURATION_BUCKETS_SECS) {
            if seconds <= bound {
                *bucket += 1;
            }
        }
    }

    /// The exposition text: the counter and the histogram of every series, in the text format a scraper reads.
    pub fn exposition(&self) -> String {
        let series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        let mut out = String::from(
            "# HELP novel_http_requests_total Requests answered by route and status.\n             # TYPE novel_http_requests_total counter\n",
        );
        for ((route, status), series) in series.iter() {
            out.push_str(&format!(
                "novel_http_requests_total{{route=\"{}\",status=\"{status}\"}} {}\n",
                label(route),
                series.count
            ));
        }
        out.push_str(
            "# HELP novel_http_request_duration_seconds Request duration by route and status.\n             # TYPE novel_http_request_duration_seconds histogram\n",
        );
        for ((route, status), series) in series.iter() {
            let labels = format!("route=\"{}\",status=\"{status}\"", label(route));
            for (bucket, bound) in series.buckets.iter().zip(DURATION_BUCKETS_SECS) {
                out.push_str(&format!(
                    "novel_http_request_duration_seconds_bucket{{{labels},le=\"{bound}\"}} {bucket}\n"
                ));
            }
            out.push_str(&format!(
                "novel_http_request_duration_seconds_bucket{{{labels},le=\"+Inf\"}} {}\n",
                series.count
            ));
            out.push_str(&format!(
                "novel_http_request_duration_seconds_sum{{{labels}}} {}\n",
                series.sum
            ));
            out.push_str(&format!(
                "novel_http_request_duration_seconds_count{{{labels}}} {}\n",
                series.count
            ));
        }
        out
    }
}

/// A label value: `\` and `"` escaped, as the exposition format requires.
fn label(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

/// The counting layer: every `/api` answer, by route template and status, with the time it took.
pub async fn metrics_layer(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let route = matched_route(req.extensions())
        .unwrap_or(UNMATCHED_ROUTE)
        .to_owned();
    let started = Instant::now();
    let response = next.run(req).await;
    st.metrics.record(
        &route,
        response.status().as_u16(),
        started.elapsed().as_secs_f64(),
    );
    response
}

/// The metrics surface: `GET /metrics` in the exposition format. It is served on its own loopback listener
/// (`METRICS_LISTEN_ADDR`), never on `/api`, so a proxy misconfiguration cannot publish it (S-R6d).
pub fn metrics_router(metrics: Arc<Metrics>) -> Router {
    Router::new()
        .route("/metrics", get(metrics_text))
        .with_state(metrics)
}

/// `GET /metrics`: the exposition text.
async fn metrics_text(State(metrics): State<Arc<Metrics>>) -> impl IntoResponse {
    (
        [(CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        metrics.exposition(),
    )
}
