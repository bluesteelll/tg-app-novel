//! One user's erasure (META-PLAN "Privacy", Erasure; per-player §3.9 R13): [`ERASURE_ORDER`] run as ONE
//! transaction, one statement per clause, children first, `users` anonymised last.
//!
//! Every statement is a `&'static str` literal and the user id is always bound as `$1`. The schema gate
//! `no_dynamic_sql` bans the escape hatches (`AssertSqlSafe`, `QueryBuilder`, a leaked `String`) and any `format!`
//! next to an sqlx call, so the text is never built at run time; `every_clause_of_the_order_has_its_statement`
//! pins each literal to its clause of [`ERASURE_ORDER`], so a clause added to the order without a statement fails
//! the suite instead of being skipped.
//!
//! `resource_ledger.idem_key` is never rewritten: it is the UNIQUE gift idempotency arbiter (`0004_economy.sql`), and
//! a gift replay is detected by reading it back (`db/economy.rs`), so a sender's id inside a recipient's row stays.

use crate::db::{Clause, ERASURE_ORDER, Repo};
use crate::ids::UserId;

/// What one erasure changed, per table, in [`ERASURE_ORDER`] order. It carries no user id: the record line is the
/// admin's reply, and a log line that named a player would be exactly what the erasure removes.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ErasureTally {
    /// Every table a statement ran on, with the rows it changed (0 when there was nothing to change).
    pub tables: Vec<(&'static str, u64)>,
}

impl ErasureTally {
    /// The rows changed over every table.
    pub fn total(&self) -> u64 {
        self.tables.iter().map(|(_, rows)| *rows).sum()
    }
}

impl Repo {
    /// Erases `user`'s personal data in ONE transaction: every clause of every step of [`ERASURE_ORDER`], in order,
    /// children first, `users` anonymised last. A `Keep` clause runs no statement, so `payments`, `orders`, both
    /// refund tables and the ledger rows with a charge stay for accounting. A second call for the same user changes
    /// nothing. An error rolls the whole transaction back, so a half-erased user is never committed.
    ///
    /// The transaction takes a `FOR UPDATE` row lock on the `users` row before the first step, so a writer that
    /// needs a lock on that row - the key-share lock every foreign-key insert into a child table takes, the
    /// `FOR NO KEY UPDATE` of `pre_checkout` and of the users upsert - waits behind the erasure instead of
    /// committing a row of this user after its step's `DELETE`. The pinned `lock_timeout` turns the wait into 55P03
    /// and a redelivery, never a hang. A writer that reaches the database after the erasure commits is not excluded:
    /// the runbook asks for an idle player and a second run.
    pub async fn erase_user(&self, user: UserId) -> Result<ErasureTally, sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        // First statement of the transaction: the row lock. An id the database does not hold locks nothing and the
        // erasure still succeeds, so a redelivery or a replay after a restore is unchanged.
        sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
            .bind(user.0)
            .fetch_optional(&mut *tx)
            .await?;
        let mut tally = ErasureTally::default();
        for step in ERASURE_ORDER {
            let mut rows = 0;
            let mut ran = false;
            for clause in step.clauses {
                if matches!(clause, Clause::Keep { .. }) {
                    continue;
                }
                let Some(sql) = statement(step.table, clause) else {
                    // The order and the statements drifted apart: skipping the clause would leave the user's rows
                    // behind, so the erasure is refused instead. The suite pins that this cannot happen.
                    return Err(sqlx::Error::Decode(
                        "an ERASURE_ORDER clause has no erasure statement".into(),
                    ));
                };
                rows += sqlx::query(sql)
                    .bind(user.0)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected();
                ran = true;
            }
            if ran {
                tally.tables.push((step.table, rows));
            }
        }
        tx.commit().await?;
        Ok(tally)
    }
}

/// The statement of one clause of [`ERASURE_ORDER`], or `None` when the clause runs none (a `Keep`, or a clause
/// with no statement yet). Every arm is a literal whose table, column and filter are the clause's own, and the
/// user id is bound as `$1`.
pub fn statement(table: &str, clause: &Clause) -> Option<&'static str> {
    Some(match *clause {
        Clause::Delete { column, filter } => match (table, column, filter) {
            ("achievement_unlocks", "user_id", None) => {
                "DELETE FROM achievement_unlocks WHERE user_id = $1"
            }
            ("stat_events", "user_id", None) => "DELETE FROM stat_events WHERE user_id = $1",
            ("hint_unlocks", "user_id", None) => "DELETE FROM hint_unlocks WHERE user_id = $1",
            ("puzzle_values", "user_id", None) => "DELETE FROM puzzle_values WHERE user_id = $1",
            ("puzzle_progress", "user_id", None) => {
                "DELETE FROM puzzle_progress WHERE user_id = $1"
            }
            ("saves", "user_id", None) => "DELETE FROM saves WHERE user_id = $1",
            ("consents", "user_id", None) => "DELETE FROM consents WHERE user_id = $1",
            ("friend_requests", "from_id", None) => {
                "DELETE FROM friend_requests WHERE from_id = $1"
            }
            ("friend_requests", "to_id", None) => "DELETE FROM friend_requests WHERE to_id = $1",
            ("friendships", "user_lo", None) => "DELETE FROM friendships WHERE user_lo = $1",
            ("friendships", "user_hi", None) => "DELETE FROM friendships WHERE user_hi = $1",
            ("friend_blocks", "user_id", None) => "DELETE FROM friend_blocks WHERE user_id = $1",
            ("user_handles", "user_id", None) => "DELETE FROM user_handles WHERE user_id = $1",
            ("invite_codes", "user_id", None) => "DELETE FROM invite_codes WHERE user_id = $1",
            ("referrals", "invitee_id", None) => "DELETE FROM referrals WHERE invitee_id = $1",
            ("resource_ledger", "user_id", Some("charge_id IS NULL")) => {
                "DELETE FROM resource_ledger WHERE user_id = $1 AND charge_id IS NULL"
            }
            ("resource_balances", "user_id", None) => {
                "DELETE FROM resource_balances WHERE user_id = $1"
            }
            ("entitlements", "user_id", None) => "DELETE FROM entitlements WHERE user_id = $1",
            _ => return None,
        },
        Clause::Null { column } => match (table, column) {
            ("referrals", "inviter_id") => {
                "UPDATE referrals SET inviter_id = NULL WHERE inviter_id = $1"
            }
            ("resource_ledger", "counterpart_id") => {
                "UPDATE resource_ledger SET counterpart_id = NULL WHERE counterpart_id = $1"
            }
            _ => return None,
        },
        Clause::Anonymize { column, .. } => match (table, column) {
            ("users", "id") => {
                "UPDATE users SET first_name = '', language_code = NULL WHERE id = $1"
            }
            _ => return None,
        },
        Clause::Keep { .. } => return None,
    })
}
