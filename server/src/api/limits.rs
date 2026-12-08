//! The global backstop limiter of `/api` (cut 4.8): per user for the authenticated routes, per client address for
//! `/api/auth`, `/api/health` and `/api/privacy`. The webhook is outside `/api`, so it is never limited
//! (S-R6a: Telegram's redeliveries would pile up and the webhook could be disabled).
//!
//! A backstop, never a replacement: the per-endpoint windows (orders, gifts, puzzle attempts, shares) are untouched.
//! A request with no key - no valid token on an authenticated route, no socket peer on a per-IP route - is not
//! limited at all, so a route's own answer (a 401 today) never changes unless a window is spent.

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::{Mutex, PoisonError};

use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::http::header::AUTHORIZATION;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::AppState;
use crate::api::client_addr::client_addr;
use crate::api::matched_route;
use crate::api::share::RateWindow;
use crate::auth::verify_token;
use crate::error::ApiError;
use crate::ids::UserId;

/// Requests one user may make per [`USER_WINDOW_SECS`]. A backstop: generous enough that no existing suite and no
/// e2e spec spends it, tight enough that one account cannot flood the process.
pub const USER_REQUESTS_PER_WINDOW: usize = 600;

/// The per-user window: one rolling minute.
pub const USER_WINDOW_SECS: i64 = 60;

/// Requests one client address may make per [`IP_WINDOW_SECS`] on the tokenless routes.
pub const IP_REQUESTS_PER_WINDOW: usize = 300;

/// The per-address window: one rolling minute.
pub const IP_WINDOW_SECS: i64 = 60;

/// The routes limited per client address rather than per user, as `routes()` declares them.
const PER_IP_ROUTES: [&str; 3] = ["/auth", "/health", "/privacy"];

/// Both windows of one process, in memory (single instance, Q1): a restart forgets them.
pub struct Limits {
    /// The window of the token's subject.
    per_user: RateWindow,
    /// The window of the client address.
    per_ip: IpWindow,
}

impl Limits {
    /// The two windows: `user_limit` per `user_window_secs` for a user, `ip_limit` per `ip_window_secs` for a
    /// client address.
    pub fn new(
        user_limit: usize,
        user_window_secs: i64,
        ip_limit: usize,
        ip_window_secs: i64,
    ) -> Limits {
        Limits {
            per_user: RateWindow::new(user_limit, user_window_secs),
            per_ip: IpWindow::new(ip_limit, ip_window_secs),
        }
    }

    /// The production backstop.
    pub fn production() -> Limits {
        Limits::new(
            USER_REQUESTS_PER_WINDOW,
            USER_WINDOW_SECS,
            IP_REQUESTS_PER_WINDOW,
            IP_WINDOW_SECS,
        )
    }

    /// Whether `route` is limited per client address rather than per user. The nested router sees the path with
    /// `/api` stripped, the matched template keeps it, so both spellings are accepted.
    pub fn takes_per_ip(route: &str) -> bool {
        let declared = route.strip_prefix("/api").unwrap_or(route);
        PER_IP_ROUTES.contains(&declared)
    }

    /// Takes one slot for `route` at `now`, or `Err(retry_after_secs)`. A key that is `None` takes nothing: no
    /// valid token is no per-user key, and no socket peer is no per-IP key - never a window shared by everybody.
    pub fn take(
        &self,
        route: &str,
        user: Option<UserId>,
        client: Option<IpAddr>,
        now: i64,
    ) -> Result<(), i64> {
        if Self::takes_per_ip(route) {
            client.map_or(Ok(()), |ip| self.per_ip.take(ip, now))
        } else {
            user.map_or(Ok(()), |user| self.per_user.take(user, now))
        }
    }
}

/// A rolling window per client address: at most `limit` takes in any `window_secs`. In memory and process-wide; the
/// lock is never held across an `.await`.
pub struct IpWindow {
    /// The takes allowed per window.
    limit: usize,
    /// The window's length.
    window_secs: i64,
    /// The takes per address, and the last sweep.
    state: Mutex<IpWindowState>,
}

/// What an [`IpWindow`] holds.
struct IpWindowState {
    /// Each address's takes still in the window, oldest first.
    by_ip: HashMap<IpAddr, VecDeque<i64>>,
    /// When every address's takes were last pruned.
    swept_at: i64,
}

impl IpWindow {
    /// An empty window of `limit` takes per `window_secs`.
    pub fn new(limit: usize, window_secs: i64) -> IpWindow {
        IpWindow {
            limit,
            window_secs,
            state: Mutex::new(IpWindowState {
                by_ip: HashMap::new(),
                swept_at: i64::MIN,
            }),
        }
    }

    /// Takes one slot of `ip` at `now`, or `Err(retry_after_secs)`: when the address's oldest take leaves the window,
    /// at least 1. Drops the address's takes at or before `now - window`; prunes every address's at most once per
    /// window, so the map holds only addresses that took a slot in the last two windows.
    pub fn take(&self, ip: IpAddr, now: i64) -> Result<(), i64> {
        let cutoff = now.saturating_sub(self.window_secs);
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if now.saturating_sub(state.swept_at) >= self.window_secs {
            state.by_ip.retain(|_, takes| {
                drop_old(takes, cutoff);
                !takes.is_empty()
            });
            state.swept_at = now;
        }
        let takes = state.by_ip.entry(ip).or_default();
        drop_old(takes, cutoff);
        if takes.len() >= self.limit {
            let oldest = takes.front().copied().unwrap_or(now);
            return Err(oldest
                .saturating_add(self.window_secs)
                .saturating_sub(now)
                .max(1));
        }
        takes.push_back(now);
        Ok(())
    }
}

/// Drops the takes at or before `cutoff` (they are in time order).
fn drop_old(takes: &mut VecDeque<i64>, cutoff: i64) {
    while takes.front().is_some_and(|&at| at <= cutoff) {
        takes.pop_front();
    }
}

/// The user of `headers`' `Authorization: Bearer <token>` when the token verifies at the state's clock, else
/// `None` (no per-user key: a request that is 401 today stays 401). The scheme is read here rather than through
/// `auth::extract`, whose reader is private to that module.
fn token_user(st: &AppState, headers: &HeaderMap) -> Option<UserId> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, credentials) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return None;
    }
    verify_token(
        &st.keys.token,
        credentials.trim_start_matches(' '),
        st.clock.now(),
    )
    .ok()
}

/// The limiter: one slot per request, keyed by the client address on the tokenless routes and by the token's
/// subject on the others; a spent window answers 429 with `Retry-After` before the handler runs.
pub async fn layer(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let route = matched_route(req.extensions())
        .map(str::to_owned)
        .unwrap_or_else(|| req.uri().path().to_owned());
    let user = token_user(&st, req.headers());
    let client = client_addr(req.extensions(), req.headers(), &st.trusted_proxies);
    match st.limits.take(&route, user, client, st.clock.now()) {
        Ok(()) => next.run(req).await,
        Err(retry_after_secs) => ApiError::RateLimited { retry_after_secs }.into_response(),
    }
}
