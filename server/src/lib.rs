//! The tg-app-novel server: initData auth, saves, entitlements, Stars payments and paid-content delivery.

// Also set by `[workspace.lints.rust]`; the attribute holds even for a member that forgets `[lints] workspace`.
#![forbid(unsafe_code)]

pub mod api;
pub mod auth;
pub mod catalog;
pub mod clock;
pub mod config;
pub mod content;
pub mod db;
pub mod error;
pub mod ids;
pub mod meta;
pub mod puzzles;
pub mod telegram;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::post;

use crate::api::Metrics;
use crate::api::client_addr::Cidr;
use crate::api::legal::{Policy, PolicyError};
use crate::api::limits::Limits;
use crate::api::share::{RateWindow, SHARE_WINDOW_SECS, SHARES_PER_HOUR};
use crate::api::static_files::{BuildId, StaticDir};
use crate::auth::Keys;
use crate::catalog::{CATALOG_JSON, Catalog};
use crate::clock::{Clock, SystemClock};
use crate::config::Config;
use crate::content::{ContentError, ContentStore};
use crate::db::Repo;
use crate::telegram::gateway::{BotGateway, FrankensteinGateway, GatewayError};

/// Everything a handler can reach. Built only by [`AppState::new`]: `#[non_exhaustive]` makes a struct literal (or a
/// functional update) outside this crate a compile error, so every caller gets the production wiring.
#[derive(Clone)]
#[non_exhaustive]
pub struct AppState {
    /// The repository seam: the only way to the database.
    pub repo: Repo,
    /// The configuration the state was built from.
    pub cfg: Arc<Config>,
    /// The MAC keys derived from `cfg`.
    pub keys: Arc<Keys>,
    /// The time source: the system clock, or a fixed one set by [`AppState::with_clock`] in tests.
    pub clock: Arc<dyn Clock>,
    /// The content loaded from `cfg.content_dir` at startup: the story index, the paid chapters, the puzzle index,
    /// the gated asset index and the meta index.
    pub content: Arc<ContentStore>,
    /// The products for sale: every paid chapter of `content`'s index, priced by `server/catalog.json`.
    pub catalog: Arc<Catalog>,
    /// The privacy page, substituted once at startup from the compiled template and `cfg.privacy_operator_file`.
    pub policy: Arc<Policy>,
    /// The Bot API: frankenstein's client on `cfg`'s token and environment, or a fake set by
    /// [`AppState::with_gateway`] (tests, the dev app).
    pub gateway: Arc<dyn BotGateway>,
    /// The per-user window of `POST /api/share` ([`SHARES_PER_HOUR`] per rolling hour), in memory: one per state and
    /// shared by its clones (a re-clocked test state keeps it); a restart forgets it.
    pub share_limit: Arc<RateWindow>,
    /// The global backstop limiter of `/api` (per user, per client address), in memory: one per state and shared by
    /// its clones; a restart forgets it.
    pub limits: Arc<Limits>,
    /// The proxy source ranges whose `X-Forwarded-For` is read (`TRUSTED_PROXY_ADDRS`); empty: no proxy is trusted,
    /// so the socket peer is the key.
    pub trusted_proxies: Arc<Vec<Cidr>>,
    /// The metrics registry every `/api` answer is counted in.
    pub metrics: Arc<Metrics>,
    /// The address the metrics surface listens on (`METRICS_LISTEN_ADDR`); loopback only.
    pub metrics_addr: SocketAddr,
}

impl AppState {
    /// Loads the content from `CONTENT_DIR`, builds the catalog from it and the compiled-in `server/catalog.json`, the
    /// privacy page from the compiled template and `PRIVACY_OPERATOR_FILE` ([`Policy::load`]), and the Bot API gateway
    /// from the config ([`FrankensteinGateway::from_config`]: `BOT_TOKEN` on the base of `TELEGRAM_ENV`), then
    /// connects the database pool to `DATABASE_URL` and applies the migrations. Content, catalog, privacy policy and
    /// gateway come first: a refusal ([`StartupError::Content`], [`StartupError::Privacy`],
    /// [`StartupError::Gateway`]) opens no pool. Creates no database: a missing or unreachable one is a
    /// [`StartupError::Db`].
    pub async fn new(cfg: Config) -> Result<AppState, StartupError> {
        let content = ContentStore::load(&cfg.content_dir).await?;
        let catalog = Catalog::build(CATALOG_JSON, &content)?;
        let policy = Policy::load(cfg.privacy_operator_file.as_deref(), cfg.telegram_env).await?;
        let gateway = FrankensteinGateway::from_config(&cfg)?;
        let repo = Repo::open(&cfg.database_url).await?;
        if let Err(e) = repo.migrate().await {
            // Close at once: the pool's connections end now, not whenever the last clone of the pool is dropped.
            repo.close().await;
            return Err(e.into());
        }
        Ok(AppState {
            repo,
            keys: Arc::new(Keys::from_config(&cfg)),
            cfg: Arc::new(cfg),
            clock: Arc::new(SystemClock),
            content: Arc::new(content),
            catalog: Arc::new(catalog),
            policy: Arc::new(policy),
            gateway: Arc::new(gateway),
            share_limit: Arc::new(RateWindow::new(SHARES_PER_HOUR, SHARE_WINDOW_SECS)),
            limits: Arc::new(Limits::production()),
            trusted_proxies: Arc::new(Vec::new()),
            metrics: Arc::new(Metrics::new()),
            metrics_addr: config::DEFAULT_METRICS_LISTEN_ADDR,
        })
    }

    /// The same state reading its time from `clock` (tests pin the time; a later time is a new state).
    pub fn with_clock(self, clock: Arc<dyn Clock>) -> AppState {
        AppState { clock, ..self }
    }

    /// The same state selling from `catalog` (tests prove a route reads the catalog, not a constant).
    pub fn with_catalog(self, catalog: Arc<Catalog>) -> AppState {
        AppState { catalog, ..self }
    }

    /// The same state calling the Bot API through `gateway` (tests and the dev app install a fake).
    pub fn with_gateway(self, gateway: Arc<dyn BotGateway>) -> AppState {
        AppState { gateway, ..self }
    }

    /// The same state reading the forwarded address only from a socket peer inside `proxies`
    /// (`TRUSTED_PROXY_ADDRS`; the app's side of the proxy contract, [`api::client_addr`]).
    pub fn with_trusted_proxies(self, proxies: Vec<Cidr>) -> AppState {
        AppState {
            trusted_proxies: Arc::new(proxies),
            ..self
        }
    }

    /// The same state serving its metrics on `addr` (`METRICS_LISTEN_ADDR`, loopback only).
    pub fn with_metrics_addr(self, addr: SocketAddr) -> AppState {
        AppState {
            metrics_addr: addr,
            ..self
        }
    }

    /// The same state limiting through `limits` (tests exhaust a small window; production uses
    /// [`Limits::production`]).
    pub fn with_limits(self, limits: Limits) -> AppState {
        AppState {
            limits: Arc::new(limits),
            ..self
        }
    }
}

/// Why the server could not start.
#[derive(Debug, thiserror::Error)]
pub enum StartupError {
    /// The database could not be opened.
    #[error("database: {0}")]
    Db(#[from] sqlx::Error),
    /// A migration failed or no longer matches the database's record of it.
    #[error("migrations: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
    /// The content directory is missing, incomplete or invalid, or `server/catalog.json` does not fit it.
    #[error("content: {0}")]
    Content(#[from] ContentError),
    /// The Bot API client could not be built.
    #[error("bot api client: {0}")]
    Gateway(#[from] GatewayError),
    /// The host file named by `PRIVACY_OPERATOR_FILE` is unreadable or invalid, or under prod a placeholder is left.
    #[error("privacy policy: {0}")]
    Privacy(#[from] PolicyError),
}

/// The production routes without a served client (tests, `server-dev`): `/api` with no build id, and Telegram's
/// webhook. Dev-only routes live in `server-dev` and are never routable here.
pub fn build_router(state: AppState) -> Router {
    routes(state, None)
}

/// The production app (`server serve`): the routes, every `/api` response naming `static_dir`'s build id, then the
/// built client of `static_dir` behind them ([`api::static_files::with_static`]); without one, [`build_router`].
pub fn app(state: AppState, static_dir: Option<&StaticDir>) -> Router {
    match static_dir {
        Some(dir) => api::static_files::with_static(routes(state, Some(dir.build_id())), dir),
        None => build_router(state),
    }
}

/// `/api` (with `build_id`'s header when given), and Telegram's webhook with its own 1 MB body limit (outside `/api`,
/// so none of its layers apply).
fn routes(state: AppState, build_id: Option<&BuildId>) -> Router {
    Router::new()
        .nest("/api", api::router(build_id, state.clone()))
        .route(
            "/telegram/webhook",
            post(telegram::webhook::webhook)
                // Inert for this handler: it takes the raw `Body`, and `to_bytes(body, WEBHOOK_BODY_LIMIT)` in
                // `webhook.rs` is the limit, after the secret check (L9 O7); kept for an extractor-based handler.
                .layer(DefaultBodyLimit::max(telegram::webhook::WEBHOOK_BODY_LIMIT)),
        )
        .with_state(state)
}
