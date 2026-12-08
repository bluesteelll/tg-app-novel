//! The `server` binary: `server serve` (the default) runs the HTTP server, with the built client from `STATIC_DIR`
//! when it is set; `server setup` registers the bot's webhook, command menus and menu button with Telegram, once per
//! deploy (no database, no content).

#![forbid(unsafe_code)]

use std::future::IntoFuture;
use std::process::ExitCode;

use server::api::static_files::{self, StaticDir};
use server::config::{self, Config, TelegramEnv};
use server::telegram::gateway::FrankensteinGateway;
use server::telegram::{payments, reconcile, setup, texts};
use server::{AppState, db};
use tokio::net::TcpListener;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    match std::env::args().nth(1).as_deref() {
        None | Some("serve") => serve().await,
        Some("setup") => bot_setup().await,
        Some(other) => {
            error!(
                command = other,
                "unknown command; usage: server [serve|setup]"
            );
            ExitCode::FAILURE
        }
    }
}

/// The bot texts checked before anything else is opened or built (critique O3, O6): a file that does not parse, or a
/// draft under `TELEGRAM_ENV=prod`, refuses the start; drafts under test are a warning. Whether the start goes on.
fn bot_texts_ok(env: TelegramEnv) -> bool {
    match texts::startup_check(env) {
        Ok(drafts) if drafts.is_empty() => {
            info!("bot texts checked");
            true
        }
        Ok(drafts) => {
            warn!(
                drafts = %drafts.join(", "),
                "bot texts checked; drafts left (TELEGRAM_ENV=prod refuses them)"
            );
            true
        }
        Err(e) => {
            error!("bot texts refused: {e}");
            false
        }
    }
}

/// `server setup`: the configuration, the bot texts, the production gateway on it, then the one setup call. Opens no
/// database.
async fn bot_setup() -> ExitCode {
    let cfg = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(e) => {
            error!("{e}");
            return ExitCode::FAILURE;
        }
    };
    if !bot_texts_ok(cfg.telegram_env) {
        return ExitCode::FAILURE;
    }
    let gateway = match FrankensteinGateway::from_config(&cfg) {
        Ok(gateway) => gateway,
        Err(e) => {
            error!("bot api client: {e}");
            return ExitCode::FAILURE;
        }
    };
    match setup::run(&gateway, &cfg).await {
        Ok(()) => {
            info!(
                webhook = %setup::app_url(&cfg.public_app_url, "telegram/webhook"),
                "bot set up"
            );
            ExitCode::SUCCESS
        }
        Err(e) => {
            error!("setup failed: {e}");
            ExitCode::FAILURE
        }
    }
}

async fn serve() -> ExitCode {
    let cfg = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(e) => {
            error!("{e}");
            return ExitCode::FAILURE;
        }
    };
    // The two variables R6 adds are not part of `Config` (its struct literal is built by the test harness, which is
    // not this lane's file): they are read here, through the same lookup seam, and passed into the state.
    let metrics_addr = match config::metrics_listen_addr_from_env() {
        Ok(addr) => addr,
        Err(e) => {
            error!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let trusted_proxies = match config::trusted_proxy_addrs_from_env() {
        Ok(ranges) => ranges,
        Err(e) => {
            error!("{e}");
            return ExitCode::FAILURE;
        }
    };
    // First: every later step refuses under prod on its own (the policy placeholders, a closed database), so only a
    // check placed before them can be seen refusing.
    if !bot_texts_ok(cfg.telegram_env) {
        return ExitCode::FAILURE;
    }
    // Principle 0 before anything else is opened: a STATIC_DIR that could serve paid content refuses the start.
    let static_dir = match &cfg.static_dir {
        None => None,
        Some(dir) => match static_files::check(dir, &cfg.content_dir).await {
            Ok(dir) => {
                // The deploy check (LBI D8): this id is what every `/api` answer names, and must equal the dist's file.
                info!(build_id = %dir.build_id(), "static dir checked");
                Some(dir)
            }
            Err(e) => {
                error!("static dir refused: {e}");
                return ExitCode::FAILURE;
            }
        },
    };
    // The target only (host:port/database): DATABASE_URL may hold a password, so it is never logged.
    info!(database = %db::database_target(&cfg.database_url), "opening database");
    let listen_addr = cfg.listen_addr;
    let state = match AppState::new(cfg).await {
        Ok(state) => state,
        Err(e) => {
            error!("startup failed: {e}");
            return ExitCode::FAILURE;
        }
    };
    let state = state
        .with_trusted_proxies(trusted_proxies)
        .with_metrics_addr(metrics_addr);
    let repo = state.repo.clone();
    let result = run(listen_addr, state, static_dir.as_ref()).await;
    // The pool lives until the server has stopped; close it so the pool closes its connections.
    repo.close().await;
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            error!("server failed: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Serves `state` on `listen_addr` until Ctrl+C, with the automatic refund sweep (owner Q9) and the Stars
/// reconciliation (R5) beside it: both are spawned once the listener is bound and stopped (aborted, then awaited)
/// when serving ends, before `serve` closes the pool. An abort lands at one of their `.await`s; an attempt cut after
/// its claim is retried after its lease, and a reconciliation run cut mid-walk stores no position.
async fn run(
    listen_addr: std::net::SocketAddr,
    state: AppState,
    static_dir: Option<&StaticDir>,
) -> std::io::Result<()> {
    let sweep_state = state.clone();
    let reconciliation_state = state.clone();
    let metrics_addr = state.metrics_addr;
    let metrics = state.metrics.clone();
    let app = server::app(state, static_dir);
    let listener = TcpListener::bind(listen_addr).await?;
    info!(addr = %listener.local_addr()?, "listening");
    let sweep = tokio::spawn(payments::run_auto_refund_sweep(sweep_state));
    let reconciliation = tokio::spawn(reconcile::run_reconciliation(reconciliation_state));
    // The metrics surface is a second listener in THIS task, never a third spawned one: the deploy unit's stop
    // timeout is sized for exactly the two background tasks above. A refused metrics port does not stop the API.
    let metrics_listener = match TcpListener::bind(metrics_addr).await {
        Ok(listener) => {
            info!(addr = %listener.local_addr()?, "metrics listening");
            Some(listener)
        }
        Err(e) => {
            error!("metrics listener refused on {metrics_addr}: {e}");
            None
        }
    };
    let api = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .into_future();
    let served = match metrics_listener {
        Some(metrics_listener) => {
            let mut api = Box::pin(api);
            let mut metrics = Box::pin(
                axum::serve(metrics_listener, server::api::metrics_router(metrics)).into_future(),
            );
            // Whichever ends first, the API is what the process is for: a metrics listener that stops on its own is
            // logged and the API keeps serving until its own graceful shutdown is done.
            tokio::select! {
                res = &mut api => res,
                res = &mut metrics => {
                    match res {
                        Ok(()) => warn!("metrics listener closed"),
                        Err(e) => error!("metrics listener ended: {e}"),
                    }
                    api.await
                }
            }
        }
        None => api.await,
    };
    sweep.abort();
    match sweep.await {
        Ok(()) => {}
        Err(e) if e.is_cancelled() => {}
        Err(e) => error!("auto-refund sweep ended: {e}"),
    }
    reconciliation.abort();
    match reconciliation.await {
        Ok(()) => {}
        Err(e) if e.is_cancelled() => {}
        Err(e) => error!("stars reconciliation ended: {e}"),
    }
    served
}

async fn shutdown_signal() {
    if let Err(e) = tokio::signal::ctrl_c().await {
        // Without a Ctrl+C handler the server keeps running instead of shutting down at once.
        error!("cannot listen for Ctrl+C: {e}");
        std::future::pending::<()>().await;
    }
    info!("shutting down");
}
