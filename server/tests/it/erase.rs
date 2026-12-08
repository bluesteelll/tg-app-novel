//! The admin's `/erase <user_id>` (META-PLAN "Privacy", Erasure; per-player §3.9 R13): one transaction runs
//! `ERASURE_ORDER`, children first, `users` anonymised last, and the accounting rows stay. Every state calls the Bot
//! API through `RecordingGateway`: no test reaches Telegram.

use axum::body::Body;
use axum::http::Request;
use axum::http::header::CONTENT_TYPE;
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Value, json};
use server::AppState;
use server::auth::{data_check_string, secret_key};
use server::db::erase::statement;
use server::db::{Clause, ERASURE_ORDER};
use server::ids::UserId;
use server::puzzles::Lang;
use server::telegram::gateway::OutMessage;
use server::telegram::texts::{self, fill};
use sha2::Sha256;
use sqlx::{AssertSqlSafe, Connection, PgConnection};

use crate::bot::{messages, say};
use crate::catalog::{ANN, T0};
use crate::common::{self, TEST_ADMIN_ID};
use crate::payments::invoice_state;
use crate::refunds::BEN;

/// A user id the database does not hold: erasing it must still succeed, so a redelivery or a replay after a restore
/// is safe.
const STRANGER: i64 = 999_999;

fn report(failures: &[String]) {
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// Runs `sql` with `binds` on `c`; a failure panics: the seed is a fixture, not the code under test. Every
/// seed statement is a literal, hence `&'static str`.
async fn exec(c: &mut PgConnection, sql: &'static str, binds: &[i64]) {
    let mut query = sqlx::query(sql);
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(&mut *c).await.unwrap();
}

/// One row per table of [`ERASURE_ORDER`] for `ANN`, and `BEN`'s rows that name `ANN`, so every clause has
/// something to do; the accounting rows (`payments`, `orders`, `unrecorded_refunds`, `auto_refunds`) and the
/// ledger row with a charge are there to be kept.
async fn seed(st: &AppState) {
    let mut c = common::raw_db(st).await;
    // Money facts and refund records: kept for accounting.
    exec(
        &mut c,
        "INSERT INTO payments (telegram_payment_charge_id, invoice_payload, user_id, amount, currency, \
         provider_payment_charge_id, paid_at) \
         VALUES ('c-ann', 'o_ann', $1, 1, 'XTR', '', $2), ('c-ben', 'o_ben', $3, 1, 'XTR', '', $2)",
        &[ANN, T0, BEN],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO orders (id, user_id, product_id, amount, currency, status, created_at, checkout_at, \
         paid_at, charge_id) VALUES ('o_ann', $1, 'chapter:ch2', 1, 'XTR', 'paid', $2, $2, $2, 'c-ann')",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO unrecorded_refunds (charge_id, user_id, admin_id, refunded_at) \
         VALUES ('c-unrecorded', $1, $2, $3)",
        &[ANN, TEST_ADMIN_ID, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO auto_refunds (charge_id, created_at, attempts, refusals) VALUES ('c-ann', $1, 0, 0)",
        &[T0],
    )
    .await;
    // The player's own rows: every one of them is deleted by its step.
    exec(
        &mut c,
        "INSERT INTO achievement_unlocks (user_id, story_id, achievement_id, unlocked_at) \
         VALUES ($1, 'manor', 'first_ending', $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO stat_events (user_id, event_id, kind, story_id, chapter_id, story_version, age_ms, received_at) \
         VALUES ($1, '00000000-0000-4000-8000-000000000001', 'chapter_started', 'manor', 'ch1', \
         '0000000000000000', 0, $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO hint_unlocks (user_id, puzzle_id, tier, unlocked_at) VALUES ($1, 'ch1.drawer', 1, $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO puzzle_values (user_id, run, wrong, issued_at, puzzle_id, domain, value) \
         VALUES ($1, 1, 0, $2, 'ch1.drawer', '0000000000000000', ARRAY[1, 2]::BIGINT[])",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO puzzle_progress (user_id, puzzle_id, attempts, window_start, window_attempts, first_at) \
         VALUES ($1, 'ch1.drawer', 1, $2, 1, $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO saves (user_id, story_id, slot, rev, chapter_id, story_version, write_id, body, saved_at) \
         VALUES ($1, 'manor', 'auto', 1, 'ch1', '0000000000000000', 'w-ann', '{}', $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO consents (user_id, purpose, granted, policy_version, text_version, at) \
         VALUES ($1, 'friends_profile', true, '2026-01-01', 'friends_profile.v1', $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO friend_requests (from_id, to_id, created_at) VALUES ($1, $2, $3), ($2, $1, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO friendships (user_lo, user_hi, created_at) VALUES ($1, $2, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    // Two decline marks: the one ANN set is deleted with ANN's rows, the one BEN set on ANN stays (decision 4).
    exec(
        &mut c,
        "INSERT INTO friend_blocks (user_id, blocked_id, created_at) VALUES ($1, $2, $3), ($2, $1, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO user_handles (user_id, handle) \
         VALUES ($1, '000000000000000000000001'), ($2, '000000000000000000000002')",
        &[ANN, BEN],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO invite_codes (code, user_id, created_at) \
         VALUES ('00000000000000000000000000000001', $1, $3), \
         ('00000000000000000000000000000002', $2, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO referrals (invitee_id, inviter_id, attributed_at) VALUES ($1, $2, $3), ($2, $1, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    // The ledger: ANN's own rows without a charge are deleted, ANN's row with a charge stays with its payment, and
    // BEN's row naming ANN as the counterpart keeps its row with `counterpart_id` set NULL.
    exec(
        &mut c,
        "INSERT INTO resource_ledger (user_id, kind, amount, reason, idem_key, charge_id, counterpart_id, ref, \
         created_at) \
         VALUES ($1, 'hint', -1, 'hint_spend', 'hint:1001:ch1.drawer:1', NULL, NULL, 'ch1.drawer:1', $3), \
         ($1, 'hint', -1, 'gift_out', 'gift:1001:g1:out', NULL, $2, NULL, $3), \
         ($1, 'hint', 1, 'pack', 'pay:c-ann', 'c-ann', NULL, 'pack:hint_s', $3), \
         ($2, 'hint', 1, 'gift_in', 'gift:1001:g1:in', NULL, $1, NULL, $3)",
        &[ANN, BEN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO resource_balances (user_id, kind, balance, debt, updated_at) VALUES ($1, 'hint', 0, 1, $2)",
        &[ANN, T0],
    )
    .await;
    exec(
        &mut c,
        "INSERT INTO entitlements (user_id, product_id, charge_id, granted_at) \
         VALUES ($1, 'chapter:ch2', 'c-ann', $2)",
        &[ANN, T0],
    )
    .await;
    c.close().await.unwrap();
}

/// The rows of `table` whose `column` is `user`, narrowed by `filter` when the clause has one.
async fn rows_of(st: &AppState, table: &str, column: &str, filter: Option<&str>, user: i64) -> i64 {
    let sql = match filter {
        Some(filter) => format!("SELECT count(*) FROM {table} WHERE {column} = $1 AND {filter}"),
        None => format!("SELECT count(*) FROM {table} WHERE {column} = $1"),
    };
    let mut c = common::raw_db(st).await;
    // `AssertSqlSafe`: the table, the column and the clause's fixed filter are `ERASURE_ORDER` data; the id is
    // bound as `$1`.
    let n: i64 = sqlx::query_scalar(AssertSqlSafe(sql))
        .bind(user)
        .fetch_one(&mut c)
        .await
        .unwrap();
    c.close().await.unwrap();
    n
}

/// The rows of every table of [`ERASURE_ORDER`] and of `auto_refunds`, whatever they name: what a run that must
/// change nothing is compared against.
async fn snapshot(st: &AppState) -> Vec<(String, i64)> {
    let mut c = common::raw_db(st).await;
    let mut out = Vec::new();
    for table in ERASURE_ORDER
        .iter()
        .map(|step| step.table)
        .chain(["auto_refunds"])
    {
        let n: i64 = sqlx::query_scalar(AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
            .fetch_one(&mut c)
            .await
            .unwrap();
        out.push((table.to_owned(), n));
    }
    c.close().await.unwrap();
    out
}

/// A plain message of `text` to chat `chat`.
fn plain(chat: i64, text: &str) -> OutMessage {
    OutMessage {
        chat_id: chat,
        text: text.to_owned(),
        web_app_button: None,
    }
}

/// The record line the admin's reply must carry: the player's id and the unix time, filled into `erase_done` of the
/// committed Russian file (read from the file, so a missing text is a failure line and not a compile error).
fn record_line(user: i64) -> String {
    let file: Value = serde_json::from_str(texts::BOT_RU_JSON).unwrap();
    let template = file["texts"]["erase_done"]
        .as_str()
        .unwrap_or("<no erase_done in bot.ru.json>");
    fill(
        template,
        &[("user", &user.to_string()), ("at", &T0.to_string())],
    )
}

/// The gate: `/erase` is the admins' only, exactly like `/refund`. A player who types it gets the unknown-command
/// reply and nothing else - no lookup, no erasure, one Bot API message - while the admin's `/erase` is answered with
/// the record line, so the command exists and is gated rather than unknown.
#[tokio::test]
async fn a_non_admin_gets_the_unknown_command_reply() {
    let (st, _db, gateway) = invoice_state(&[(ANN, Some("ru")), (BEN, Some("en"))]).await;
    seed(&st).await;
    let ru = texts::texts(Lang::Ru);
    let mut failures = Vec::new();
    let (status, sent) = say(&st, &gateway, ANN, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(ANN, &ru.unknown_command)] {
        failures.push(format!(
            "non-admin /erase 1001: expected 200 and the unknown-command reply, got {status} and {sent:?}"
        ));
    }
    if messages(&gateway).len() != 1 {
        failures.push(format!(
            "non-admin /erase 1001: expected one Bot API message, got {}",
            messages(&gateway).len()
        ));
    }
    for (table, column) in [("saves", "user_id"), ("entitlements", "user_id")] {
        let left = rows_of(&st, table, column, None, ANN).await;
        if left != 1 {
            failures.push(format!(
                "non-admin /erase 1001: {table}.{column} expected the row still there, got {left}"
            ));
        }
    }
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 999999").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(STRANGER))] {
        failures.push(format!(
            "admin /erase 999999: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(STRANGER)
        ));
    }
    report(&failures);
}

/// One `/erase` leaves no row that names the player as its actor: every `Delete` and `Null` clause of
/// [`ERASURE_ORDER`] finds nothing, the `friend_blocks` rows naming the player as `blocked_id` are the only
/// exception and are enumerated, and the accounting rows - payments, orders, both refund tables and the ledger rows
/// with a charge - survive. The `users` row stays, anonymised, with its id and its timestamps (Q88: the key is not
/// touched).
#[tokio::test]
async fn one_transaction_removes_every_row_that_names_the_user_as_its_actor_and_keeps_payments_orders_and_refund_records()
 {
    let (st, _db, gateway) = invoice_state(&[(ANN, Some("ru")), (BEN, Some("en"))]).await;
    seed(&st).await;
    let mut failures = Vec::new();
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(ANN))] {
        failures.push(format!(
            "admin /erase 1001: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(ANN)
        ));
    }
    // Every clause of the order that deletes or nulls a user column finds nothing afterwards.
    for step in ERASURE_ORDER {
        for clause in step.clauses {
            let (column, filter) = match *clause {
                Clause::Delete { column, filter } => (column, filter),
                Clause::Null { column } => (column, None),
                Clause::Anonymize { .. } | Clause::Keep { .. } => continue,
            };
            let left = rows_of(&st, step.table, column, filter, ANN).await;
            if left != 0 {
                failures.push(format!(
                    "{}.{column} (filter {filter:?}): expected no row of the player, got {left}",
                    step.table
                ));
            }
        }
    }
    // The exceptions, enumerated: the decline marks OTHER players set on this player (decision 4), and the
    // accounting rows.
    for (table, column, filter, want, why) in [
        (
            "friend_blocks",
            "blocked_id",
            None,
            1,
            "another player's decline mark",
        ),
        ("payments", "user_id", None, 1, "accounting"),
        ("orders", "user_id", None, 1, "accounting"),
        ("unrecorded_refunds", "user_id", None, 1, "accounting"),
        (
            "unrecorded_refunds",
            "admin_id",
            None,
            0,
            "the admin is not the player",
        ),
        (
            "resource_ledger",
            "user_id",
            Some("charge_id IS NOT NULL"),
            1,
            "the ledger row of a payment",
        ),
    ] {
        let got = rows_of(&st, table, column, filter, ANN).await;
        if got != want {
            failures.push(format!(
                "{table}.{column} (filter {filter:?}): expected {want} kept for {why}, got {got}"
            ));
        }
    }
    // The refund record of the payment, and the other player's rows, are untouched.
    let mut c = common::raw_db(&st).await;
    let auto: i64 =
        sqlx::query_scalar("SELECT count(*) FROM auto_refunds WHERE charge_id = 'c-ann'")
            .fetch_one(&mut c)
            .await
            .unwrap();
    let ben_payment: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM payments WHERE telegram_payment_charge_id = 'c-ben'",
    )
    .fetch_one(&mut c)
    .await
    .unwrap();
    let ben_gift: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT idem_key, counterpart_id FROM resource_ledger WHERE idem_key = 'gift:1001:g1:in'",
    )
    .fetch_optional(&mut c)
    .await
    .unwrap();
    let ann: Option<(String, Option<String>, i64, i64)> = sqlx::query_as(
        "SELECT first_name, language_code, created_at, last_seen_at FROM users WHERE id = $1",
    )
    .bind(ANN)
    .fetch_optional(&mut c)
    .await
    .unwrap();
    c.close().await.unwrap();
    if auto != 1 {
        failures.push(format!(
            "auto_refunds of c-ann: expected 1 kept, got {auto}"
        ));
    }
    if ben_payment != 1 {
        failures.push(format!("BEN's payment: expected 1 kept, got {ben_payment}"));
    }
    if ben_gift != Some(("gift:1001:g1:in".to_owned(), None)) {
        failures.push(format!(
            "BEN's gift_in row: expected it kept with counterpart_id NULL, got {ben_gift:?}"
        ));
    }
    if ann != Some((String::new(), None, T0, T0)) {
        failures.push(format!(
            "users row: expected the anonymised row ('', NULL, {T0}, {T0}), got {ann:?}"
        ));
    }
    report(&failures);
}

/// A second `/erase` of the same player succeeds and changes nothing: the runbook replays an erasure after a
/// restore from a backup older than it.
#[tokio::test]
async fn a_second_run_changes_nothing() {
    let (st, _db, gateway) = invoice_state(&[(ANN, Some("ru")), (BEN, Some("en"))]).await;
    seed(&st).await;
    let mut failures = Vec::new();
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(ANN))] {
        failures.push(format!(
            "first /erase 1001: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(ANN)
        ));
    }
    let after_first = snapshot(&st).await;
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(ANN))] {
        failures.push(format!(
            "second /erase 1001: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(ANN)
        ));
    }
    let after_second = snapshot(&st).await;
    if after_second != after_first {
        failures.push(format!(
            "second run: expected the row counts unchanged {after_first:?}, got {after_second:?}"
        ));
    }
    report(&failures);
}

/// A database failure is answered 500 with no message, so Telegram redelivers the command and the erasure completes
/// without the operator (decision 3; S-R3h: never a 200 that loses the erasure). The failed run leaves nothing
/// behind - the steps before the blocked one are rolled back with it - and the redelivery erases exactly once.
#[tokio::test]
async fn a_redelivered_command_after_a_failed_statement_erases_exactly_once() {
    let (st, _db, gateway) = invoice_state(&[(ANN, Some("ru")), (BEN, Some("en"))]).await;
    seed(&st).await;
    let mut failures = Vec::new();
    let mut held = common::raw_db(&st).await;
    sqlx::raw_sql("BEGIN").execute(&mut held).await.unwrap();
    sqlx::raw_sql("LOCK TABLE entitlements IN ACCESS EXCLUSIVE MODE")
        .execute(&mut held)
        .await
        .unwrap();
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 500 || !sent.is_empty() {
        failures.push(format!(
            "/erase under a locked table: expected 500 and no message, got {status} and {sent:?}"
        ));
    }
    sqlx::raw_sql("ROLLBACK").execute(&mut held).await.unwrap();
    held.close().await.unwrap();
    // The steps before `entitlements` ran inside the failed transaction: none of them may be committed.
    for (table, column) in [
        ("achievement_unlocks", "user_id"),
        ("saves", "user_id"),
        ("resource_ledger", "user_id"),
    ] {
        let left = rows_of(&st, table, column, None, ANN).await;
        if left == 0 {
            failures.push(format!(
                "{table}.{column}: the failed run was committed, no row of the player is left"
            ));
        }
    }
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(ANN))] {
        failures.push(format!(
            "redelivered /erase 1001: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(ANN)
        ));
    }
    for (table, column) in [
        ("achievement_unlocks", "user_id"),
        ("saves", "user_id"),
        ("entitlements", "user_id"),
    ] {
        let left = rows_of(&st, table, column, None, ANN).await;
        if left != 0 {
            failures.push(format!(
                "{table}.{column}: the redelivery left {left} rows of the player"
            ));
        }
    }
    report(&failures);
}

/// The statements are literals, because the schema gate `no_dynamic_sql` bans building SQL at run time - so this
/// pins them to the order: every clause that is not a `Keep` has a statement, and each statement names its clause's
/// table, column and filter, writes an `Anonymize` clause's assignments, and binds the user as `$1`. A `Keep` runs
/// none, and no statement touches `resource_ledger.idem_key` (Q4: it is the UNIQUE gift idempotency arbiter).
#[test]
fn every_clause_of_the_order_has_its_statement() {
    let mut failures = Vec::new();
    for step in ERASURE_ORDER {
        for clause in step.clauses {
            let got = statement(step.table, clause);
            if let Some(sql) = got {
                if !sql.contains("$1") {
                    failures.push(format!("{}: {sql:?} does not bind the user id", step.table));
                }
                if sql.contains("idem_key") {
                    failures.push(format!("{}: {sql:?} touches idem_key", step.table));
                }
            }
            match *clause {
                Clause::Keep { .. } => {
                    if got.is_some() {
                        failures.push(format!("{}: a Keep clause runs {got:?}", step.table));
                    }
                }
                Clause::Delete { column, filter } => {
                    let Some(sql) = got else {
                        failures.push(format!("{}.{column}: no statement", step.table));
                        continue;
                    };
                    let mut wanted: Vec<&str> = vec![step.table, column];
                    if let Some(filter) = filter {
                        wanted.push(filter);
                    }
                    for want in wanted {
                        if !sql.contains(want) {
                            failures.push(format!(
                                "{}.{column}: {sql:?} does not name {want:?}",
                                step.table
                            ));
                        }
                    }
                }
                Clause::Null { column } => {
                    let Some(sql) = got else {
                        failures.push(format!("{}.{column}: no statement", step.table));
                        continue;
                    };
                    for want in [step.table, column] {
                        if !sql.contains(want) {
                            failures.push(format!(
                                "{}.{column}: {sql:?} does not name {want:?}",
                                step.table
                            ));
                        }
                    }
                }
                Clause::Anonymize { column, set } => {
                    let Some(sql) = got else {
                        failures.push(format!("{}.{column}: no statement", step.table));
                        continue;
                    };
                    for want in [step.table, column] {
                        if !sql.contains(want) {
                            failures.push(format!(
                                "{}.{column}: {sql:?} does not name {want:?}",
                                step.table
                            ));
                        }
                    }
                    for (name, value) in set {
                        let assignment = format!("{name} = {value}");
                        if !sql.contains(&assignment) {
                            failures.push(format!(
                                "{}.{column}: {sql:?} does not write {assignment:?}",
                                step.table
                            ));
                        }
                    }
                }
            }
        }
    }
    report(&failures);
}

/// initData for `user` named `name` with the language tag `language`, issued at `T0` and signed with the test bot
/// token: the erased player's own next launch, which the server verifies.
fn init_data(user: i64, name: &str, language: &str) -> String {
    let user_json =
        json!({ "id": user, "first_name": name, "language_code": language }).to_string();
    let mut pairs = vec![
        ("auth_date".to_owned(), T0.to_string()),
        ("user".to_owned(), user_json),
    ];
    let mut mac = Hmac::<Sha256>::new_from_slice(&secret_key(common::TEST_BOT_TOKEN)).unwrap();
    mac.update(data_check_string(&pairs).as_bytes());
    pairs.push(("hash".to_owned(), hex::encode(mac.finalize().into_bytes())));
    form_urlencoded::Serializer::new(String::new())
        .extend_pairs(&pairs)
        .finish()
}

/// `POST /api/auth` with the signed initData of `user`: one launch of the Mini App.
async fn launch(st: &AppState, user: i64, name: &str, language: &str) -> common::Reply {
    let body = json!({ "initData": init_data(user, name, language) }).to_string();
    let req = Request::post("/api/auth")
        .header(CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    common::call(st, req).await
}

/// The `users` row's name, language and `last_seen_at`.
async fn user_row(st: &AppState, user: i64) -> Option<(String, Option<String>, i64)> {
    let mut c = common::raw_db(st).await;
    let row =
        sqlx::query_as("SELECT first_name, language_code, last_seen_at FROM users WHERE id = $1")
            .bind(user)
            .fetch_optional(&mut c)
            .await
            .unwrap();
    c.close().await.unwrap();
    row
}

/// The anonymisation outlives the player's next login: the erasure keeps the `users` row and its id, and
/// `POST /api/auth` upserts that row on every launch, so a login that carried the name and the language back would
/// undo the erasure the moment the player reopens the Mini App. `last_seen_at` keeps moving: the row stays a live
/// row, only its two personal columns stay cleared.
#[tokio::test]
async fn the_next_login_of_an_erased_user_keeps_the_anonymised_row() {
    let (st, _db, gateway) = invoice_state(&[(ANN, Some("ru")), (BEN, Some("en"))]).await;
    seed(&st).await;
    let mut failures = Vec::new();
    let (status, sent) = say(&st, &gateway, TEST_ADMIN_ID, Some("ru"), "/erase 1001").await;
    if status != 200 || sent != [plain(TEST_ADMIN_ID, &record_line(ANN))] {
        failures.push(format!(
            "admin /erase 1001: expected 200 and {:?}, got {status} and {sent:?}",
            record_line(ANN)
        ));
    }
    let reply = launch(&st, ANN, "Ann", "ru").await;
    if reply.status != 200 {
        failures.push(format!(
            "the erased player's next login: expected 200, got {}",
            reply.status.as_u16()
        ));
    }
    let after_login = user_row(&st, ANN).await;
    if after_login != Some((String::new(), None, T0)) {
        failures.push(format!(
            "after the erased player's next login: expected the anonymised row ('', NULL, {T0}), got {after_login:?}"
        ));
    }
    // The same upsert a hundred seconds later, at the repository seam: `last_seen_at` must move, the two columns
    // must not.
    st.repo
        .upsert_user(UserId(ANN), "Ann", Some("ru"), T0 + 100)
        .await
        .unwrap();
    let after_upsert = user_row(&st, ANN).await;
    if after_upsert != Some((String::new(), None, T0 + 100)) {
        failures.push(format!(
            "after a later login of the erased player: expected ('', NULL, {}), got {after_upsert:?}",
            T0 + 100
        ));
    }
    report(&failures);
}
