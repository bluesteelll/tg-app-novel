//! The Stars reconciliation (R5, cut 4.7): a nightly READ-ONLY comparison of what Telegram's `getStarTransactions`
//! returns with what `payments` and `unrecorded_refunds` hold. It reports every difference to the admins and to the
//! log; it grants nothing, writes no payment, order or entitlement row, and never triggers a refund (STOP rows
//! S-R5a, S-R5b, S-R5c).
//!
//! What a run reads is bounded (S-R5d): the walk ends on an empty page or at [`PAGE_CAP`], and its position is
//! stored in `reconcile_state`, so the next tail read starts where this one stopped. The stored position NEVER
//! regresses: a run stores `max(stored, offset)`, and `offset` counts only the pages it actually read, so a full
//! re-read that failed on its first page, or one that capped below the mark, leaves the mark as it was. The row is
//! written on every path that got past the reads - an empty page, the page cap and a Bot API error included - and
//! only a database error stops the write.
//!
//! Three facts are NOT verified, and nothing here asserts them (RULING 232 (e), RULING 274 (e)): whether
//! `StarTransaction.id` is unique across a payment and its refund (the join is keyed by (id, direction), so it never
//! assumes it), which of `source` / `receiver` means money in (derived in [`direction_of`], the one place), and
//! whether `offset` walks the list in the order the tail read assumes. That last one is the blind spot the full
//! re-read exists for: a transaction at or before the stored position is only ever seen again by [`Mode::Full`].

use std::collections::HashSet;
use std::time::Duration;

use frankenstein::payments::{StarTransaction, TransactionPartner};
use tokio::time::Instant;

use crate::AppState;
use crate::db::without_nul;
use crate::telegram::gateway::{CALL_DEADLINE, OutMessage};

/// The pause between two tail reads: the nightly read of what Telegram added since the last one.
pub const RECONCILE_TAIL_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// The pause between two full re-reads: the only mode that sees a transaction at or before the stored position.
pub const RECONCILE_FULL_INTERVAL: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// How long the first tail read waits after the process started, so a deploy's two processes do not walk at once.
pub const RECONCILE_FIRST_DELAY: Duration = Duration::from_secs(60 * 60);

/// How long the first full re-read waits after the process started: after the first tail read, not before it.
pub const RECONCILE_FIRST_FULL_DELAY: Duration = Duration::from_secs(25 * 60 * 60);

/// The most transactions one `getStarTransactions` page asks for (the Bot API's own maximum).
pub const PAGE_LIMIT: u32 = 100;

/// The most pages one run reads: the walk's bound (S-R5d). At [`PAGE_LIMIT`] that is 20,000 transactions a run; a
/// run that stops here says so (`capped`) and does not compare the other direction.
pub const PAGE_CAP: u32 = 200;

/// The admin alert's fixed Russian wording (RULING 275 (c)).
///
/// OPERATOR TEXT, not a player-facing string: it goes to `ADMIN_TELEGRAM_IDS` only and never to a payer. It is
/// composed here, in code, and deliberately NOT in `server/locales/bot.*.json`: a reconciliation run reports a
/// VARIABLE-LENGTH list of findings across four classes, which the locale tables' single-event `{placeholder}`
/// template does not fit, and `server/src/telegram/texts.rs`, the locale files and `server/tests/it/bot.rs` are
/// outside this lane's lock.
const ALERT_TITLE: &str = "Сверка Stars: расхождения с Telegram";
const ALERT_OMITTED: &str = "…и ещё {n} расхождений не показано: полный список в логе сервера.";
const LINE_CHARGE_MISSING: &str = "\n• платёж {charge} на {amount}★ есть у Telegram, в базе нет (плательщик {payer}, заказ {payload})";
const LINE_REFUND_MISSING: &str =
    "\n• возврат {charge} на {amount}★ есть у Telegram, в базе не записан";
const LINE_AMOUNT_MISMATCH: &str = "\n• сумма {charge}: Telegram {telegram}★, база {database}★";
const LINE_PAYMENT_MISSING: &str = "\n• платёж {charge} на {amount}★ есть в базе, у Telegram нет";
/// The alert's lines for the rows that were counted and never compared (RULING 276 (b)(4), RULING 277 (d)): an
/// operator who reads only the alert still learns that rows were skipped.
const LINE_SKIPPED_NON_PAYMENT: &str =
    "\n• пропущено {n} строк не-платежей (партнёр не user и не fragment): они не сверялись";
const LINE_SKIPPED_UNCLASSIFIED: &str = "\n• пропущено {n} строк без направления (source и receiver оба или ни одного): они не сверялись";

/// What a payer or a payload is called in the alert when Telegram's partner does not name one.
const ALERT_UNKNOWN: &str = "неизвестен";

/// The Bot API's `sendMessage` text limit, in characters.
const ALERT_MAX_CHARS: usize = 4096;

/// Which way a Stars transaction moved the money.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Direction {
    /// Money into the bot: an incoming payment.
    Incoming,
    /// Money out of the bot: a refund.
    Outgoing,
}

/// The direction of `tx`: `source` present and no `receiver` is money into the bot, `receiver` present and no
/// `source` is money out of it; a transaction with both or with neither is not classified, is counted and is never
/// compared.
///
/// UNVERIFIED (RULING 232 (e), RULING 274 (e)): this is the cut's key decision 1 reading of the Bot API, which no
/// primary source has confirmed yet. It is the ONLY place the direction is derived, so a correction is one edit.
fn direction_of(tx: &StarTransaction) -> Option<Direction> {
    match (tx.source.is_some(), tx.receiver.is_some()) {
        (true, false) => Some(Direction::Incoming),
        (false, true) => Some(Direction::Outgoing),
        (true, true) | (false, false) => None,
    }
}

/// The payer and the invoice payload of an incoming transaction's `source`, when the partner is a user. `None` for
/// any other partner: `TransactionPartner` is `#[non_exhaustive]`.
fn payer_and_payload(partner: Option<&TransactionPartner>) -> (Option<i64>, Option<String>) {
    match partner {
        Some(TransactionPartner::User(user)) => (
            i64::try_from(user.user.id).ok(),
            user.invoice_payload.clone(),
        ),
        _ => (None, None),
    }
}

/// Whether `partner` is one of the five non-payment variants of `TransactionPartner` (RULING 276 (b)(4)): `chat`,
/// `affiliate_program`, `telegram_ads`, `telegram_api` and `other` are not a payment into or out of the bot, so a row
/// naming one is counted and never compared. `user` and `fragment` stay compared.
fn is_non_payment_partner(partner: Option<&TransactionPartner>) -> bool {
    matches!(
        partner,
        Some(
            TransactionPartner::Chat(_)
                | TransactionPartner::AffiliateProgram(_)
                | TransactionPartner::TelegramAds(_)
                | TransactionPartner::TelegramApi(_)
                | TransactionPartner::Other(_)
        )
    )
}

/// One difference between Telegram and the database. A finding is a REPORT, never an action: nothing here is
/// written back, and no finding grants, revokes or refunds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Finding {
    /// Telegram has an incoming charge `payments` does not hold: a lost `successful_payment` or a restore. The
    /// operator re-delivers or settles it by hand; the job never grants it.
    ChargeMissingInDatabase {
        /// The charge id as Telegram reports it (U+0000 replaced, as the payment path stores it).
        charge: String,
        /// The amount in Stars.
        amount: u32,
        /// The payer, when the transaction's partner is a user.
        payer: Option<i64>,
        /// The invoice payload, when the partner carries one.
        payload: Option<String>,
    },
    /// Telegram refunded a charge the database does not record as refunded.
    RefundMissingInDatabase {
        /// The charge id.
        charge: String,
        /// The amount in Stars.
        amount: u32,
    },
    /// Telegram's amount differs from the payment row's.
    AmountMismatch {
        /// The charge id.
        charge: String,
        /// The amount Telegram reports.
        telegram: u32,
        /// The amount the payment row holds.
        database: i64,
    },
    /// The database holds a payment the full re-read did not find at Telegram.
    PaymentMissingInTelegram {
        /// The charge id.
        charge: String,
        /// The amount the payment row holds.
        amount: i64,
    },
}

impl Finding {
    /// The finding as one operator line of the admin alert, in Russian. No wildcard arm: a new finding does not
    /// compile until it has its line.
    fn line(&self) -> String {
        match self {
            Finding::ChargeMissingInDatabase {
                charge,
                amount,
                payer,
                payload,
            } => LINE_CHARGE_MISSING
                .replace("{charge}", charge)
                .replace("{amount}", &amount.to_string())
                .replace(
                    "{payer}",
                    &payer
                        .map(|id| id.to_string())
                        .unwrap_or_else(|| ALERT_UNKNOWN.to_owned()),
                )
                .replace("{payload}", payload.as_deref().unwrap_or(ALERT_UNKNOWN)),
            Finding::RefundMissingInDatabase { charge, amount } => LINE_REFUND_MISSING
                .replace("{charge}", charge)
                .replace("{amount}", &amount.to_string()),
            Finding::AmountMismatch {
                charge,
                telegram,
                database,
            } => LINE_AMOUNT_MISMATCH
                .replace("{charge}", charge)
                .replace("{telegram}", &telegram.to_string())
                .replace("{database}", &database.to_string()),
            Finding::PaymentMissingInTelegram { charge, amount } => LINE_PAYMENT_MISSING
                .replace("{charge}", charge)
                .replace("{amount}", &amount.to_string()),
        }
    }
}

/// Which read a run does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// From the stored position to the end of Telegram's list: the nightly read.
    Tail,
    /// From the first transaction: the scheduled full re-read, which is the only mode that sees a transaction at or
    /// before the stored position (cut 11.6 I5).
    Full,
}

/// What one run read and reported.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReconcileReport {
    /// The findings, in the order the walk met them.
    pub findings: Vec<Finding>,
    /// How many transactions the run read.
    pub read: u32,
    /// How many pages the run asked for.
    pub pages: u32,
    /// The position the next tail read starts at.
    pub next_offset: i64,
    /// Whether the walk stopped at its page cap instead of at an empty page.
    pub capped: bool,
    /// How many transactions had no direction and were not compared.
    pub unclassified: u32,
    /// How many transactions named a non-payment partner (`chat`, `affiliate_program`, `telegram_ads`,
    /// `telegram_api`, `other`) and were counted and never compared (RULING 276 (b)(4)).
    pub non_payment: u32,
    /// The Bot API error that ended the walk, when one did.
    pub gateway_error: Option<String>,
    /// How many findings the admin alert could not carry (the full list stays in the log).
    pub omitted_from_alert: usize,
}

/// One reconciliation run of `mode`: the walk, the comparison, the stored position, the log and the one admin
/// alert. `Err` only when the database could not be read: then nothing is stored and the next run reads the same
/// place again.
pub async fn run_once(st: &AppState, mode: Mode) -> Result<ReconcileReport, sqlx::Error> {
    // The stored position is read in both modes: a full re-read starts at the first transaction, but it must
    // still leave the mark it finds untouched when it reads less than the mark.
    let stored = st.repo.reconcile_offset().await?;
    let mut offset = match mode {
        Mode::Tail => stored,
        Mode::Full => 0,
    };
    let mut report = ReconcileReport::default();
    let mut incoming: HashSet<String> = HashSet::new();
    loop {
        if report.pages >= PAGE_CAP {
            report.capped = true;
            break;
        }
        // A position past `u32::MAX` cannot be asked for; the last page is empty, so the walk ends there.
        let asked = u32::try_from(offset).unwrap_or(u32::MAX);
        let page = match st.gateway.star_transactions(asked, PAGE_LIMIT).await {
            Ok(page) => page,
            Err(e) => {
                report.gateway_error = Some(e.to_string());
                break;
            }
        };
        report.pages += 1;
        if page.is_empty() {
            break;
        }
        compare_page(st, &page, &mut report, &mut incoming).await?;
        report.read += page.len() as u32;
        offset = offset.saturating_add(page.len() as i64);
    }
    // The other direction needs the WHOLE list: a walk that stopped early would report a payment Telegram does hold.
    if mode == Mode::Full && !report.capped && report.gateway_error.is_none() {
        for row in st.repo.reconcile_all_payments().await? {
            if !incoming.contains(&row.charge) {
                report.findings.push(Finding::PaymentMissingInTelegram {
                    charge: row.charge,
                    amount: row.amount,
                });
            }
        }
    }
    // The stored position NEVER regresses: it advances only by the pages actually read, so a full re-read that
    // failed on its first page, or one that capped below the mark, leaves the mark as it was.
    let next_offset = stored.max(offset);
    report.next_offset = next_offset;
    st.repo
        .set_reconcile_offset(next_offset, st.clock.now())
        .await?;
    log_run(&report);
    report.omitted_from_alert = alert(
        st,
        &report.findings,
        report.non_payment,
        report.unclassified,
    )
    .await;
    Ok(report)
}

/// Compares one page of Telegram's transactions with `payments` and `unrecorded_refunds`: two reads, then one
/// finding per difference. Nothing is written here.
async fn compare_page(
    st: &AppState,
    page: &[StarTransaction],
    report: &mut ReconcileReport,
    incoming: &mut HashSet<String>,
) -> Result<(), sqlx::Error> {
    let ids: Vec<String> = page
        .iter()
        .map(|tx| without_nul(&tx.id).into_owned())
        .collect();
    let known = st.repo.reconcile_payments(&ids).await?;
    let unrecorded = st.repo.reconcile_unrecorded_refunds(&ids).await?;
    for (tx, id) in page.iter().zip(&ids) {
        let Some(direction) = direction_of(tx) else {
            // Not classified, so not compared (RULING 276 (b)(2)) - but Telegram does hold the id, so the full
            // re-read must not report the payment as missing (RULING 277 (d), M1).
            report.unclassified += 1;
            incoming.insert(id.clone());
            continue;
        };
        let partner = match direction {
            Direction::Incoming => tx.source.as_ref(),
            Direction::Outgoing => tx.receiver.as_ref(),
        };
        if is_non_payment_partner(partner) {
            // A Fragment withdrawal, an ad purchase or an API payment is not a difference between Telegram and the
            // database: counted, never compared (RULING 276 (b)(4)). Telegram holds the id, so the other direction
            // must not report it missing either.
            report.non_payment += 1;
            incoming.insert(id.clone());
            continue;
        }
        match direction {
            Direction::Incoming => {
                incoming.insert(id.clone());
                match known.iter().find(|row| &row.charge == id) {
                    None => {
                        let (payer, payload) = payer_and_payload(tx.source.as_ref());
                        report.findings.push(Finding::ChargeMissingInDatabase {
                            charge: id.clone(),
                            amount: tx.amount,
                            payer,
                            payload,
                        });
                    }
                    Some(row) if row.amount != i64::from(tx.amount) => {
                        report.findings.push(Finding::AmountMismatch {
                            charge: id.clone(),
                            telegram: tx.amount,
                            database: row.amount,
                        });
                    }
                    Some(_) => {}
                }
            }
            Direction::Outgoing => {
                let recorded = known
                    .iter()
                    .find(|row| &row.charge == id)
                    .is_some_and(|row| row.refunded_at.is_some())
                    || unrecorded.iter().any(|charge| charge == id);
                if !recorded {
                    report.findings.push(Finding::RefundMissingInDatabase {
                        charge: id.clone(),
                        amount: tx.amount,
                    });
                }
            }
        }
    }
    Ok(())
}

/// The run's log: every finding by itself (the alert may not carry them all), then the run's shape.
fn log_run(report: &ReconcileReport) {
    for finding in &report.findings {
        tracing::error!(
            ?finding,
            "reconciliation: a difference between Telegram and the database"
        );
    }
    if report.capped {
        tracing::warn!(
            pages = report.pages,
            "reconciliation: the walk stopped at its page cap"
        );
    }
    if let Some(error) = &report.gateway_error {
        tracing::error!(error = %error, "reconciliation: the walk stopped on a Bot API error");
    }
    if report.unclassified > 0 {
        tracing::warn!(
            unclassified = report.unclassified,
            "reconciliation: transactions with no direction were not compared"
        );
    }
    if report.non_payment > 0 {
        tracing::warn!(
            non_payment = report.non_payment,
            "reconciliation: transactions naming a non-payment partner were not compared"
        );
    }
    tracing::info!(
        read = report.read,
        pages = report.pages,
        next_offset = report.next_offset,
        findings = report.findings.len(),
        "reconciliation run"
    );
}

/// The admins' ONE alert per run (RULING 275 (c)): each admin in `st.cfg.admin_telegram_ids` gets the same Russian
/// message, one message after another, cut at one [`CALL_DEADLINE`]; a failed send is logged and is not fatal.
/// Nothing is sent when a run found nothing, and nothing is ever sent to a payer. When rows were skipped without
/// being compared, the message says how many. Returns how many findings the message could not carry.
async fn alert(st: &AppState, findings: &[Finding], non_payment: u32, unclassified: u32) -> usize {
    if findings.is_empty() {
        return 0;
    }
    let (text, omitted) = alert_text(findings, non_payment, unclassified);
    let send = async {
        for &admin in &st.cfg.admin_telegram_ids {
            let to_admin = OutMessage {
                chat_id: admin,
                text: text.clone(),
                web_app_button: None,
            };
            if let Err(e) = st.gateway.send_message(to_admin).await {
                tracing::error!(error = %e, "reconciliation: an admin's alert failed");
            }
        }
    };
    if tokio::time::timeout(CALL_DEADLINE, send).await.is_err() {
        tracing::error!("reconciliation: the alert was cut at the deadline");
    }
    omitted
}

/// The alert's text and how many findings it could not carry: the title, the two skipped-row counts when they are
/// not zero, then one line per finding while the message stays inside [`ALERT_MAX_CHARS`], then how many were left
/// out. The whole list is in the log either way.
fn alert_text(findings: &[Finding], non_payment: u32, unclassified: u32) -> (String, usize) {
    let mut text = String::from(ALERT_TITLE);
    if non_payment > 0 {
        text.push_str(&LINE_SKIPPED_NON_PAYMENT.replace("{n}", &non_payment.to_string()));
    }
    if unclassified > 0 {
        text.push_str(&LINE_SKIPPED_UNCLASSIFIED.replace("{n}", &unclassified.to_string()));
    }
    let mut omitted = 0;
    // Room for the omitted notice itself, so appending it can never cross the limit.
    let reserve = ALERT_OMITTED.chars().count() + 12;
    for finding in findings {
        let line = finding.line();
        if text.chars().count() + line.chars().count() + reserve > ALERT_MAX_CHARS {
            omitted += 1;
            continue;
        }
        text.push_str(&line);
    }
    if omitted > 0 {
        text.push('\n');
        text.push_str(&ALERT_OMITTED.replace("{n}", &omitted.to_string()));
    }
    (text, omitted)
}

/// When the scheduler runs each read: the two first delays and the two intervals.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Schedule {
    /// How long the first tail read waits after the process started.
    pub first_tail: Duration,
    /// How long the first full re-read waits after the process started.
    pub first_full: Duration,
    /// The pause between two tail reads.
    pub tail_interval: Duration,
    /// The pause between two full re-reads.
    pub full_interval: Duration,
}

impl Schedule {
    /// The production schedule: the four constants of this module.
    pub const fn production() -> Self {
        Schedule {
            first_tail: RECONCILE_FIRST_DELAY,
            first_full: RECONCILE_FIRST_FULL_DELAY,
            tail_interval: RECONCILE_TAIL_INTERVAL,
            full_interval: RECONCILE_FULL_INTERVAL,
        }
    }
}

/// The reconciliation for as long as the server serves, on the production [`Schedule`]: a tail read every
/// [`RECONCILE_TAIL_INTERVAL`], a full re-read every [`RECONCILE_FULL_INTERVAL`], one run after another so they
/// never overlap, the first of each after its own delay. `server serve` owns it: spawned once listening, aborted at
/// shutdown before the pool closes.
pub async fn run_reconciliation(st: AppState) {
    run_reconciliation_on(st, Schedule::production()).await;
}

/// The scheduler's loop itself, on `schedule`. [`run_reconciliation`] is this loop on [`Schedule::production`]; the
/// durations are a parameter so that a test can execute the loop - the only code that ever runs a full re-read in
/// production - without waiting an hour for its first delay.
pub async fn run_reconciliation_on(st: AppState, schedule: Schedule) {
    let mut tail_due = Instant::now() + schedule.first_tail;
    let mut full_due = Instant::now() + schedule.first_full;
    loop {
        tokio::time::sleep_until(tail_due.min(full_due)).await;
        let mode = if full_due <= tail_due {
            Mode::Full
        } else {
            Mode::Tail
        };
        if let Err(e) = run_once(&st, mode).await {
            tracing::error!(error = %e, "reconciliation: the run failed");
        }
        match mode {
            Mode::Tail => tail_due += schedule.tail_interval,
            Mode::Full => full_due += schedule.full_interval,
        }
    }
}
