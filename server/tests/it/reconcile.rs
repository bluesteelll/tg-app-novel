//! The Stars reconciliation (R5): `telegram::reconcile::run_once` over a fake Bot API whose `getStarTransactions`
//! pages a fixed list by `offset` / `limit`, against a migrated database seeded with the payment rows each test
//! names. Every test asserts what the run REPORTED, and the ones whose name says so assert what it did NOT do: no
//! payment, order, entitlement, balance or ledger row appears, and `refundStarPayment` is never called (S-R5a,
//! S-R5b, S-R5c).
//!
//! The fake answers every other gateway method with `Disabled`: a reconciliation run must never call them. One
//! test drives the scheduler itself (`run_reconciliation_on`), the only code that can ever run a full re-read in
//! production.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use frankenstein::payments::{
    TransactionPartner, TransactionPartnerOther, TransactionPartnerTelegramApi,
    TransactionPartnerUser, TransactionType,
};
use frankenstein::types::User;
use server::AppState;
use server::ids::{ChargeId, UserId};
use server::telegram::gateway::{
    BotGateway, BoxFut, GatewayError, InvoiceSpec, OutMessage, PreparedMessage, PreparedShare,
    SetupSpec, StarTransaction,
};
use server::telegram::reconcile::{
    Finding, Mode, PAGE_CAP, Schedule, run_once, run_reconciliation_on,
};
use sqlx::Connection;

use crate::common;

/// An order id in the payload grammar, as an invoice payload.
const ORDER: &str = "o_0123456789abcdef0123456789abcdef";

/// The payer of every seeded row.
const PAYER: i64 = 1001;

/// When Telegram's transactions happened.
const DATE: u64 = 1_700_000_000;

/// What the fake Bot API saw.
#[derive(Default)]
struct StarsLog {
    /// Every `getStarTransactions` call as (offset, limit), in order.
    pages: Vec<(u32, u32)>,
    /// Every message sent, in order.
    messages: Vec<OutMessage>,
    /// Every `refundStarPayment` call, in order: a reconciliation run must leave this empty.
    refunds: Vec<(UserId, ChargeId)>,
    /// The error every `getStarTransactions` call answers with, when a test asks for one.
    read_error: Option<String>,
}

/// The Bot API the reconciliation runs against: `transactions` is Telegram's whole list, paged by `offset` /
/// `limit` the way the cut's key decision 2 describes it (an offset past the end answers an empty page).
struct StarsGateway {
    /// Telegram's list, in the order the pages return it.
    transactions: Vec<StarTransaction>,
    /// Every page answers the whole list, whatever the offset: the walk never sees an empty page and stops at its
    /// cap.
    endless: bool,
    /// What was asked and sent.
    log: Mutex<StarsLog>,
}

impl StarsGateway {
    /// The fake answering `transactions`.
    fn new(transactions: Vec<StarTransaction>) -> Arc<StarsGateway> {
        Arc::new(StarsGateway {
            transactions,
            endless: false,
            log: Mutex::new(StarsLog::default()),
        })
    }

    /// The fake answering `transactions` on every page, whatever the offset.
    fn endless(transactions: Vec<StarTransaction>) -> Arc<StarsGateway> {
        Arc::new(StarsGateway {
            transactions,
            endless: true,
            log: Mutex::new(StarsLog::default()),
        })
    }

    /// Answers every `getStarTransactions` call with `message`: a Bot API refusal.
    fn fail_reads(&self, message: &str) {
        self.log().read_error = Some(message.to_owned());
    }

    /// Every `getStarTransactions` call as (offset, limit), in order.
    fn pages(&self) -> Vec<(u32, u32)> {
        self.log().pages.clone()
    }

    /// Every message sent, in order.
    fn messages(&self) -> Vec<OutMessage> {
        self.log().messages.clone()
    }

    /// Every `refundStarPayment` call, in order.
    fn refunds(&self) -> Vec<(UserId, ChargeId)> {
        self.log().refunds.clone()
    }

    /// The log; a test that panicked while holding it left it readable.
    fn log(&self) -> MutexGuard<'_, StarsLog> {
        self.log.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl BotGateway for StarsGateway {
    fn create_invoice_link(&self, _spec: InvoiceSpec) -> BoxFut<'_, Result<String, GatewayError>> {
        Box::pin(async { Err(GatewayError::Disabled) })
    }

    fn answer_pre_checkout(
        &self,
        _query_id: String,
        _verdict: Result<(), String>,
    ) -> BoxFut<'_, Result<(), GatewayError>> {
        Box::pin(async { Err(GatewayError::Disabled) })
    }

    fn refund_star_payment(
        &self,
        user: UserId,
        charge: ChargeId,
    ) -> BoxFut<'_, Result<(), GatewayError>> {
        Box::pin(async move {
            self.log().refunds.push((user, charge));
            Ok(())
        })
    }

    fn send_message(&self, msg: OutMessage) -> BoxFut<'_, Result<(), GatewayError>> {
        Box::pin(async move {
            self.log().messages.push(msg);
            Ok(())
        })
    }

    fn setup(&self, _s: SetupSpec) -> BoxFut<'_, Result<(), GatewayError>> {
        Box::pin(async { Err(GatewayError::Disabled) })
    }

    fn save_prepared_inline_message(
        &self,
        _user: UserId,
        _share: PreparedShare,
    ) -> BoxFut<'_, Result<PreparedMessage, GatewayError>> {
        Box::pin(async { Err(GatewayError::Disabled) })
    }

    fn bot_username(&self) -> BoxFut<'_, Result<String, GatewayError>> {
        Box::pin(async { Err(GatewayError::Disabled) })
    }

    fn star_transactions(
        &self,
        offset: u32,
        limit: u32,
    ) -> BoxFut<'_, Result<Vec<StarTransaction>, GatewayError>> {
        Box::pin(async move {
            {
                let mut log = self.log();
                log.pages.push((offset, limit));
                if let Some(e) = &log.read_error {
                    return Err(GatewayError::Api(e.clone()));
                }
            }
            if self.endless {
                return Ok(self.transactions.clone());
            }
            let start = offset as usize;
            let end = start
                .saturating_add(limit as usize)
                .min(self.transactions.len());
            Ok(if start >= self.transactions.len() {
                Vec::new()
            } else {
                self.transactions[start..end].to_vec()
            })
        })
    }
}

/// The user a transaction names as its partner.
fn partner(payer: i64, payload: Option<&str>) -> TransactionPartner {
    let user = User::builder()
        .id(u64::try_from(payer).unwrap_or_default())
        .is_bot(false)
        .first_name("Ann".to_owned())
        .build();
    TransactionPartner::User(Box::new(
        TransactionPartnerUser::builder()
            .transaction_type(TransactionType::InvoicePayment)
            .user(user)
            .maybe_invoice_payload(payload.map(str::to_owned))
            .build(),
    ))
}

/// An incoming transaction: money into the bot, so `source` is set and `receiver` is not.
fn incoming(id: &str, amount: u32, payer: i64, payload: Option<&str>) -> StarTransaction {
    StarTransaction::builder()
        .id(id.to_owned())
        .amount(amount)
        .date(DATE)
        .maybe_source(Some(partner(payer, payload)))
        .build()
}

/// An outgoing transaction: money out of the bot, so `receiver` is set and `source` is not.
fn outgoing(id: &str, amount: u32, payer: i64) -> StarTransaction {
    StarTransaction::builder()
        .id(id.to_owned())
        .amount(amount)
        .date(DATE)
        .maybe_receiver(Some(partner(payer, None)))
        .build()
}

/// A transaction that names BOTH a source and a receiver: the Bot API should not do it, and the job must not guess
/// its direction.
fn both_ways(id: &str, amount: u32, payer: i64) -> StarTransaction {
    StarTransaction::builder()
        .id(id.to_owned())
        .amount(amount)
        .date(DATE)
        .maybe_source(Some(partner(payer, Some(ORDER))))
        .maybe_receiver(Some(partner(payer, None)))
        .build()
}

/// An incoming transaction whose partner is not a payment into the bot: a Telegram API payment.
fn non_payment_incoming(id: &str, amount: u32) -> StarTransaction {
    StarTransaction::builder()
        .id(id.to_owned())
        .amount(amount)
        .date(DATE)
        .maybe_source(Some(TransactionPartner::TelegramApi(
            TransactionPartnerTelegramApi::builder()
                .request_count(1)
                .build(),
        )))
        .build()
}

/// An outgoing transaction whose partner is not a refund: a movement of the bot's own Stars.
fn non_payment_outgoing(id: &str, amount: u32) -> StarTransaction {
    StarTransaction::builder()
        .id(id.to_owned())
        .amount(amount)
        .date(DATE)
        .maybe_receiver(Some(TransactionPartner::Other(
            TransactionPartnerOther::builder().build(),
        )))
        .build()
}

/// A `payments` row for `charge`, paid by `payer` at `amount`, not refunded.
async fn seed_payment(st: &AppState, charge: &str, payer: i64, amount: i64) {
    let mut conn = common::raw_db(st).await;
    sqlx::query(
        "INSERT INTO payments (telegram_payment_charge_id, invoice_payload, user_id, amount, currency, \
         provider_payment_charge_id, paid_at) VALUES ($1, $2, $3, $4, 'XTR', '', 1700000000)",
    )
    .bind(charge)
    .bind(ORDER)
    .bind(payer)
    .bind(amount)
    .execute(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();
}

/// Marks `charge` refunded, as the revoke would.
async fn seed_refunded(st: &AppState, charge: &str) {
    let mut conn = common::raw_db(st).await;
    sqlx::query(
        "UPDATE payments SET refunded_at = 1700000100 WHERE telegram_payment_charge_id = $1",
    )
    .bind(charge)
    .execute(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();
}

/// The position the next tail read starts at, as stored.
async fn stored_offset(st: &AppState) -> i64 {
    let mut conn = common::raw_db(st).await;
    let offset = sqlx::query_scalar("SELECT next_offset FROM reconcile_state WHERE id = 1")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    offset
}

/// Stores the position the next tail read starts at.
async fn set_offset(st: &AppState, next_offset: i64) {
    let mut conn = common::raw_db(st).await;
    sqlx::query("UPDATE reconcile_state SET next_offset = $1 WHERE id = 1")
        .bind(next_offset)
        .execute(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
}

/// `charge`'s `refunded_at`, or `None` when no payment holds it.
async fn refunded_at(st: &AppState, charge: &str) -> Option<i64> {
    let mut conn = common::raw_db(st).await;
    let row: Option<Option<i64>> = sqlx::query_scalar(
        "SELECT refunded_at FROM payments WHERE telegram_payment_charge_id = $1",
    )
    .bind(charge)
    .fetch_optional(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();
    row.flatten()
}

/// The row counts of every table a reconciliation run must leave alone, ordered by table.
async fn money_counts(st: &AppState) -> Vec<(String, i64)> {
    let mut conn = common::raw_db(st).await;
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT 'auto_refunds', count(*) FROM auto_refunds \
         UNION ALL SELECT 'entitlements', count(*) FROM entitlements \
         UNION ALL SELECT 'orders', count(*) FROM orders \
         UNION ALL SELECT 'payments', count(*) FROM payments \
         UNION ALL SELECT 'resource_balances', count(*) FROM resource_balances \
         UNION ALL SELECT 'resource_ledger', count(*) FROM resource_ledger \
         UNION ALL SELECT 'unrecorded_refunds', count(*) FROM unrecorded_refunds \
         ORDER BY 1",
    )
    .fetch_all(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();
    rows
}

/// A migrated state and the fake Bot API of `gateway`.
async fn state_with(gateway: Arc<StarsGateway>) -> (AppState, common::TestDb, Arc<StarsGateway>) {
    let (st, db) = common::test_state().await;
    (st.with_gateway(gateway.clone()), db, gateway)
}

/// The state of a test: a migrated database and the fake Bot API of `transactions`.
async fn state(
    transactions: Vec<StarTransaction>,
) -> (AppState, common::TestDb, Arc<StarsGateway>) {
    state_with(StarsGateway::new(transactions)).await
}

fn report(failures: &[String]) {
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// The mismatch of `got` against `want`, when there is one.
fn expect_findings(got: &[Finding], want: &[Finding]) -> Option<String> {
    (got != want).then(|| format!("findings: expected {want:?}, got {got:?}"))
}

/// A database error as `(SQLSTATE, constraint) message`; any other error as its text.
fn describe_error(e: &sqlx::Error) -> String {
    match e {
        sqlx::Error::Database(db) => format!(
            "({}, {}) {db}",
            db.code().as_deref().unwrap_or("no code"),
            db.constraint().unwrap_or("no constraint")
        ),
        other => other.to_string(),
    }
}

/// Telegram has an incoming charge `payments` does not hold: the run reports the charge, the payer and the payload,
/// and grants nothing - no row of `payments`, `orders`, `entitlements`, `resource_balances` or `resource_ledger`
/// appears and `refundStarPayment` is never called.
#[tokio::test]
async fn a_charge_telegram_has_and_the_database_lacks_is_reported_never_granted() {
    let (st, _db, gateway) = state(vec![incoming("ch_missing", 5, PAYER, Some(ORDER))]).await;
    let before = money_counts(&st).await;
    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &run.findings,
        &[Finding::ChargeMissingInDatabase {
            charge: "ch_missing".to_owned(),
            amount: 5,
            payer: Some(PAYER),
            payload: Some(ORDER.to_owned()),
        }],
    ));
    let after = money_counts(&st).await;
    if after != before {
        failures.push(format!(
            "the money tables changed: before {before:?}, after {after:?}"
        ));
    }
    if !gateway.refunds().is_empty() {
        failures.push(format!(
            "refundStarPayment was called: {:?}",
            gateway.refunds()
        ));
    }
    report(&failures);
}

/// Telegram refunded a charge the database still shows as unrefunded: the run reports it and writes nothing. A
/// refund the database already records (the same charge's `refunded_at`, or an `unrecorded_refunds` row) is not
/// reported.
#[tokio::test]
async fn a_refund_telegram_made_and_the_database_lacks_is_reported() {
    let (st, _db, _gateway) = state(vec![
        outgoing("ch_ref", 5, PAYER),
        outgoing("ch_done", 5, PAYER),
        outgoing("ch_unrecorded", 5, PAYER),
    ])
    .await;
    seed_payment(&st, "ch_ref", PAYER, 5).await;
    seed_payment(&st, "ch_done", PAYER, 5).await;
    seed_refunded(&st, "ch_done").await;
    let mut conn = common::raw_db(&st).await;
    sqlx::query(
        "INSERT INTO unrecorded_refunds (charge_id, user_id, admin_id, refunded_at) \
         VALUES ('ch_unrecorded', $1, 900000001, 1700000100)",
    )
    .bind(PAYER)
    .execute(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();

    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &run.findings,
        &[Finding::RefundMissingInDatabase {
            charge: "ch_ref".to_owned(),
            amount: 5,
        }],
    ));
    if refunded_at(&st, "ch_ref").await.is_some() {
        failures.push("ch_ref was marked refunded by the run".to_owned());
    }
    report(&failures);
}

/// Telegram's amount differs from the payment row's: the run reports both. A charge whose amount matches is not
/// reported.
#[tokio::test]
async fn an_amount_mismatch_is_reported() {
    let (st, _db, _gateway) = state(vec![
        incoming("ch_amt", 7, PAYER, Some(ORDER)),
        incoming("ch_ok", 5, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_amt", PAYER, 5).await;
    seed_payment(&st, "ch_ok", PAYER, 5).await;
    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &run.findings,
        &[Finding::AmountMismatch {
            charge: "ch_amt".to_owned(),
            telegram: 7,
            database: 5,
        }],
    ));
    report(&failures);
}

/// The tail read advances the stored position by what it read, so a second run starts there, reads an empty page and
/// reports nothing new - the first run's finding is not reported twice.
#[tokio::test]
async fn the_offset_advances_and_a_second_run_reports_nothing_new() {
    let (st, _db, gateway) = state(vec![
        incoming("ch_a", 1, PAYER, Some(ORDER)),
        incoming("ch_b", 1, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_a", PAYER, 1).await;

    let first = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &first.findings,
        &[Finding::ChargeMissingInDatabase {
            charge: "ch_b".to_owned(),
            amount: 1,
            payer: Some(PAYER),
            payload: Some(ORDER.to_owned()),
        }],
    ));
    if first.next_offset != 2 || stored_offset(&st).await != 2 {
        failures.push(format!(
            "the stored position after the first run: expected 2, got {} (the report says {})",
            stored_offset(&st).await,
            first.next_offset
        ));
    }

    let second = run_once(&st, Mode::Tail).await.unwrap();
    failures.extend(expect_findings(&second.findings, &[]));
    if second.read != 0 {
        failures.push(format!(
            "the second run read: expected 0 transactions, got {}",
            second.read
        ));
    }
    // Each run ends on an empty page, so the first asks (0, 100) and (2, 100) and the second asks (2, 100).
    let pages = gateway.pages();
    if pages != [(0, 100), (2, 100), (2, 100)] {
        failures.push(format!(
            "the pages asked for: expected [(0, 100), (2, 100)], got {pages:?}"
        ));
    }
    report(&failures);
}

/// A walk ends on an empty page: three transactions that the database matches produce two calls (the second one
/// empty), no page cap and no finding.
#[tokio::test]
async fn an_empty_page_ends_the_walk() {
    let (st, _db, gateway) = state(vec![
        incoming("ch_1", 1, PAYER, Some(ORDER)),
        incoming("ch_2", 2, PAYER, Some(ORDER)),
        incoming("ch_3", 3, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    seed_payment(&st, "ch_2", PAYER, 2).await;
    seed_payment(&st, "ch_3", PAYER, 3).await;

    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(&run.findings, &[]));
    if run.read != 3 || run.pages != 2 || run.next_offset != 3 || run.capped {
        failures.push(format!(
            "the walk: expected read 3, pages 2, next_offset 3, capped false, got read {}, pages {}, next_offset {}, capped {}",
            run.read, run.pages, run.next_offset, run.capped
        ));
    }
    let pages = gateway.pages();
    if pages != [(0, 100), (3, 100)] {
        failures.push(format!(
            "the pages asked for: expected [(0, 100), (3, 100)], got {pages:?}"
        ));
    }
    report(&failures);
}

/// A run with two differences sends ONE message to the admin, naming both, and nothing to the payer; a second run
/// that finds nothing new sends nothing.
#[tokio::test]
async fn the_admin_alert_is_sent_once_per_run() {
    let (st, _db, gateway) = state(vec![
        incoming("ch_missing", 5, PAYER, Some(ORDER)),
        incoming("ch_amt", 7, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_amt", PAYER, 5).await;

    let first = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    if first.findings.len() != 2 {
        failures.push(format!(
            "the first run's findings: expected 2, got {:?}",
            first.findings
        ));
    }
    let messages = gateway.messages();
    if messages.len() != 1 {
        failures.push(format!(
            "the messages sent: expected exactly 1, got {} ({messages:?})",
            messages.len()
        ));
    } else {
        let message = &messages[0];
        if message.chat_id != common::TEST_ADMIN_ID {
            failures.push(format!(
                "the alert's chat: expected the admin {}, got {}",
                common::TEST_ADMIN_ID,
                message.chat_id
            ));
        }
        for charge in ["ch_missing", "ch_amt"] {
            if !message.text.contains(charge) {
                failures.push(format!(
                    "the alert does not name {charge}: {:?}",
                    message.text
                ));
            }
        }
    }

    let _second = run_once(&st, Mode::Tail).await.unwrap();
    if gateway.messages().len() != 1 {
        failures.push(format!(
            "a run with nothing new sent a message: {:?}",
            gateway.messages()
        ));
    }
    report(&failures);
}

/// `offset` skips, so a refund that sits at or before the stored position is never read again by the tail read: only
/// the full re-read, which starts at the first transaction, reports it.
#[tokio::test]
async fn a_refund_at_or_before_the_high_water_mark_is_reported_by_the_full_re_read() {
    let (st, _db, _gateway) = state(vec![
        incoming("ch_1", 1, PAYER, Some(ORDER)),
        outgoing("ch_1", 1, PAYER),
        incoming("ch_2", 1, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    seed_payment(&st, "ch_2", PAYER, 1).await;
    // The high-water mark: the tail read starts after the refund.
    set_offset(&st, 2).await;

    let tail = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(&tail.findings, &[]));

    let full = run_once(&st, Mode::Full).await.unwrap();
    failures.extend(expect_findings(
        &full.findings,
        &[Finding::RefundMissingInDatabase {
            charge: "ch_1".to_owned(),
            amount: 1,
        }],
    ));
    report(&failures);
}

/// A full re-read whose first page fails reads nothing at all, so it must leave the stored position exactly where it
/// was: the position advances only by pages actually read, and a run that could not read what it would skip does not
/// move the mark.
#[tokio::test]
async fn a_full_run_whose_first_page_fails_leaves_the_stored_position_unchanged() {
    let gateway = StarsGateway::new(vec![incoming("ch_1", 1, PAYER, Some(ORDER))]);
    gateway.fail_reads("the Bot API refused the call");
    let (st, _db, _gateway) = state_with(gateway).await;
    set_offset(&st, 7).await;

    let run = run_once(&st, Mode::Full).await.unwrap();
    let mut failures = Vec::new();
    if run.gateway_error.is_none() {
        failures.push("gateway_error: expected the Bot API error to end the walk".to_owned());
    }
    if run.read != 0 || run.pages != 0 {
        failures.push(format!(
            "the walk: expected 0 read and 0 pages, got {} and {}",
            run.read, run.pages
        ));
    }
    let stored = stored_offset(&st).await;
    if run.next_offset != 7 || stored != 7 {
        failures.push(format!(
            "the stored position: expected 7, got {stored} (the report says {})",
            run.next_offset
        ));
    }
    failures.extend(expect_findings(&run.findings, &[]));
    report(&failures);
}

/// A full re-read that stops at its page cap having read less than the stored mark must not put the mark back: the
/// position advances by pages actually read and never regresses.
#[tokio::test]
async fn a_capped_full_run_does_not_regress_the_stored_position() {
    // Every page is the same single transaction, so the walk reads PAGE_CAP pages of one row and stops at its cap
    // having advanced to PAGE_CAP - far below the 500 already stored.
    let (st, _db, _gateway) = state_with(StarsGateway::endless(vec![incoming(
        "ch_1",
        1,
        PAYER,
        Some(ORDER),
    )]))
    .await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    set_offset(&st, 500).await;

    let run = run_once(&st, Mode::Full).await.unwrap();
    let mut failures = Vec::new();
    if !run.capped || run.pages != PAGE_CAP {
        failures.push(format!(
            "the walk: expected capped at {PAGE_CAP} pages, got capped {} and {} pages",
            run.capped, run.pages
        ));
    }
    let stored = stored_offset(&st).await;
    if run.next_offset != 500 || stored != 500 {
        failures.push(format!(
            "the stored position: expected 500, got {stored} (the report says {})",
            run.next_offset
        ));
    }
    report(&failures);
}

/// A payment Telegram holds as a row whose direction could not be derived is NOT reported missing at Telegram: the
/// row is counted and never compared, but Telegram does hold the charge.
#[tokio::test]
async fn a_payment_telegram_holds_as_an_unclassified_row_is_not_reported_missing() {
    let (st, _db, _gateway) = state(vec![both_ways("ch_both", 5, PAYER)]).await;
    seed_payment(&st, "ch_both", PAYER, 5).await;

    let run = run_once(&st, Mode::Full).await.unwrap();
    let mut failures = Vec::new();
    if run.unclassified != 1 {
        failures.push(format!(
            "unclassified: expected 1, got {}",
            run.unclassified
        ));
    }
    failures.extend(expect_findings(&run.findings, &[]));
    report(&failures);
}

/// A capped full re-read does not compare the other direction: the list was not read whole, so a payment the
/// database holds and the pages did not show is NOT reported missing at Telegram.
#[tokio::test]
async fn a_capped_full_re_read_reports_no_payment_missing_at_telegram() {
    let (st, _db, _gateway) = state_with(StarsGateway::endless(vec![incoming(
        "ch_1",
        1,
        PAYER,
        Some(ORDER),
    )]))
    .await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    // In the database, not in the list: only a full re-read that read the whole list could report it.
    seed_payment(&st, "ch_extra", PAYER, 1).await;

    let run = run_once(&st, Mode::Full).await.unwrap();
    let mut failures = Vec::new();
    if !run.capped {
        failures.push("capped: expected true".to_owned());
    }
    if run
        .findings
        .iter()
        .any(|f| matches!(f, Finding::PaymentMissingInTelegram { .. }))
    {
        failures.push(format!(
            "the capped walk reported the other direction: {:?}",
            run.findings
        ));
    }
    report(&failures);
}

/// The other direction, reached for real: a payment the database holds and a whole, uncapped full re-read did not
/// find at Telegram is reported.
#[tokio::test]
async fn a_payment_the_database_holds_and_telegram_lacks_is_reported_by_the_full_re_read() {
    let (st, _db, _gateway) = state(vec![incoming("ch_1", 1, PAYER, Some(ORDER))]).await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    seed_payment(&st, "ch_gone", PAYER, 7).await;

    let run = run_once(&st, Mode::Full).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &run.findings,
        &[Finding::PaymentMissingInTelegram {
            charge: "ch_gone".to_owned(),
            amount: 7,
        }],
    ));
    report(&failures);
}

/// The migration's own invariant, asserted the way the house convention asks for: (SQLSTATE, constraint), never the
/// message text.
#[tokio::test]
async fn reconcile_state_holds_exactly_one_row() {
    let (st, _db) = common::test_state().await;
    let mut conn = common::raw_db(&st).await;
    let mut failures = Vec::new();
    for (case, res) in [
        (
            "a second row",
            sqlx::query(
                "INSERT INTO reconcile_state (id, next_offset, updated_at) VALUES (2, 0, 0)",
            )
            .execute(&mut conn)
            .await,
        ),
        (
            "the row re-keyed",
            sqlx::query("UPDATE reconcile_state SET id = 3 WHERE id = 1")
                .execute(&mut conn)
                .await,
        ),
    ] {
        match res {
            Err(sqlx::Error::Database(ref e))
                if e.code().as_deref() == Some("23514")
                    && e.constraint() == Some("reconcile_state_singleton") => {}
            Err(e) => failures.push(format!(
                "case {case}: expected (23514, reconcile_state_singleton), got {}",
                describe_error(&e)
            )),
            Ok(_) => failures.push(format!(
                "case {case}: expected (23514, reconcile_state_singleton), got Ok"
            )),
        }
    }
    conn.close().await.unwrap();
    report(&failures);
}

/// A findings list longer than the Bot API's message limit is cut: the alert stays inside 4096 characters and says
/// how many findings it could not carry, and the run reports the same number.
#[tokio::test]
async fn the_alert_stays_inside_the_bot_api_limit_and_says_what_it_left_out() {
    let list: Vec<StarTransaction> = (0..120)
        .map(|i| {
            incoming(
                &format!("ch_a_very_long_charge_identifier_{i:04}"),
                5,
                PAYER,
                Some(ORDER),
            )
        })
        .collect();
    let (st, _db, gateway) = state(list).await;

    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    if run.omitted_from_alert == 0 {
        failures.push(format!(
            "omitted_from_alert: expected some findings left out, got {}",
            run.omitted_from_alert
        ));
    }
    let messages = gateway.messages();
    if messages.len() != 1 {
        failures.push(format!(
            "the messages sent: expected exactly 1, got {}",
            messages.len()
        ));
    } else {
        let text = &messages[0].text;
        let length = text.chars().count();
        if length > 4096 {
            failures.push(format!(
                "the alert length: expected at most 4096 characters, got {length}"
            ));
        }
        if !text.contains("не показано") {
            failures.push(format!("the alert carries no omitted notice: {text:?}"));
        }
    }
    report(&failures);
}

/// A row whose partner is neither a user nor Fragment is not a payment into or out of the bot: it is counted and
/// never compared, so no finding - and above all no refund finding - points the operator at `/refund` on the
/// strength of it. The alert says how many rows were skipped.
#[tokio::test]
async fn a_non_payment_partner_row_is_counted_and_never_compared() {
    let (st, _db, gateway) = state(vec![
        non_payment_incoming("ch_api", 5),
        non_payment_outgoing("ch_withdraw", 3),
        incoming("ch_missing", 5, PAYER, Some(ORDER)),
    ])
    .await;

    let run = run_once(&st, Mode::Tail).await.unwrap();
    let mut failures = Vec::new();
    failures.extend(expect_findings(
        &run.findings,
        &[Finding::ChargeMissingInDatabase {
            charge: "ch_missing".to_owned(),
            amount: 5,
            payer: Some(PAYER),
            payload: Some(ORDER.to_owned()),
        }],
    ));
    if run.non_payment != 2 {
        failures.push(format!("non_payment: expected 2, got {}", run.non_payment));
    }
    if run.unclassified != 0 {
        failures.push(format!(
            "unclassified: expected 0, got {}",
            run.unclassified
        ));
    }
    let messages = gateway.messages();
    if messages.len() != 1 {
        failures.push(format!(
            "the messages sent: expected exactly 1, got {}",
            messages.len()
        ));
    } else if !messages[0].text.contains("пропущено 2") {
        failures.push(format!(
            "the alert does not say how many rows were skipped: {:?}",
            messages[0].text
        ));
    }
    report(&failures);
}

/// The scheduler itself: the only code that can ever run a full re-read in production. It runs the tail read at its
/// first delay, the full re-read at its own, and one run after another; the production constants are hours, so the
/// witness drives the same loop on a millisecond schedule.
#[tokio::test]
async fn the_scheduler_runs_one_tail_read_and_one_full_re_read() {
    let (st, _db, gateway) = state(vec![
        incoming("ch_1", 1, PAYER, Some(ORDER)),
        incoming("ch_2", 1, PAYER, Some(ORDER)),
    ])
    .await;
    seed_payment(&st, "ch_1", PAYER, 1).await;
    seed_payment(&st, "ch_2", PAYER, 1).await;
    // The tail read starts at the stored position; the full re-read starts at the first transaction.
    set_offset(&st, 1).await;
    let before = money_counts(&st).await;

    let schedule = Schedule {
        first_tail: Duration::from_millis(10),
        first_full: Duration::from_millis(60),
        tail_interval: Duration::from_secs(3600),
        full_interval: Duration::from_secs(3600),
    };
    let task = tokio::spawn(run_reconciliation_on(st.clone(), schedule));
    let deadline = Instant::now() + Duration::from_secs(10);
    while gateway.pages().len() < 4 {
        assert!(
            Instant::now() < deadline,
            "the scheduler did not run both reads: {:?}",
            gateway.pages()
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Let the second run finish its writes before the task is dropped.
    tokio::time::sleep(Duration::from_millis(100)).await;
    task.abort();
    let _ = task.await;

    let mut failures = Vec::new();
    let pages = gateway.pages();
    if pages != [(1, 100), (2, 100), (0, 100), (2, 100)] {
        failures.push(format!(
            "the pages asked for: expected [(1, 100), (2, 100), (0, 100), (2, 100)], got {pages:?}"
        ));
    }
    if !gateway.messages().is_empty() {
        failures.push(format!(
            "a run with nothing to report sent a message: {:?}",
            gateway.messages()
        ));
    }
    let after = money_counts(&st).await;
    if after != before {
        failures.push(format!(
            "the money tables changed: before {before:?}, after {after:?}"
        ));
    }
    if !gateway.refunds().is_empty() {
        failures.push(format!(
            "refundStarPayment was called: {:?}",
            gateway.refunds()
        ));
    }
    report(&failures);
}
