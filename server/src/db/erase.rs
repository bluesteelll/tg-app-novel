//! One user's erasure (META-PLAN "Privacy", Erasure; per-player §3.9 R13): [`ERASURE_ORDER`] run as ONE
//! transaction, one statement per clause, children first, `users` anonymised last.
//!
//! The statements are built from the compile-time order: a table name, a column name, a clause's fixed `filter` and
//! an `Anonymize` assignment are `&'static str` data of [`ERASURE_ORDER`], never input, and the user id is always
//! bound as `$1`. `resource_ledger.idem_key` is never rewritten: it is the UNIQUE gift idempotency arbiter
//! (`0004_economy.sql`), and a gift replay is detected by reading it back (`db/economy.rs`), so a sender's id inside
//! a recipient's row stays.

use sqlx::AssertSqlSafe;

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
    pub async fn erase_user(&self, user: UserId) -> Result<ErasureTally, sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        let mut tally = ErasureTally::default();
        for step in ERASURE_ORDER {
            let mut rows = 0;
            let mut ran = false;
            for clause in step.clauses {
                let Some(sql) = statement(step.table, clause) else {
                    continue;
                };
                // `AssertSqlSafe`: the text is `statement()`'s, built from `&'static str` data of
                // `ERASURE_ORDER` only, and the user id is bound as `$1` (sqlx 0.9 asks for this audit).
                rows += sqlx::query(AssertSqlSafe(sql))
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

/// The statement of one clause, or `None` for a `Keep` (the rows stay on purpose). Only `&'static str` data of
/// [`ERASURE_ORDER`] enters the text; the user id is bound as `$1`.
fn statement(table: &str, clause: &Clause) -> Option<String> {
    Some(match *clause {
        Clause::Delete {
            column,
            filter: None,
        } => format!("DELETE FROM {table} WHERE {column} = $1"),
        Clause::Delete {
            column,
            filter: Some(filter),
        } => format!("DELETE FROM {table} WHERE {column} = $1 AND {filter}"),
        Clause::Null { column } => {
            format!("UPDATE {table} SET {column} = NULL WHERE {column} = $1")
        }
        Clause::Anonymize { column, set } => {
            let assignments: Vec<String> = set
                .iter()
                .map(|(column, value)| format!("{column} = {value}"))
                .collect();
            format!(
                "UPDATE {table} SET {} WHERE {column} = $1",
                assignments.join(", ")
            )
        }
        Clause::Keep { .. } => return None,
    })
}
