//! The Stars reconciliation's SQL (R5, cut 4.7): what `telegram::reconcile` reads of `payments` and
//! `unrecorded_refunds`, and the one row the job owns - its own read position in `reconcile_state`.
//!
//! Every statement here is a SELECT, except [`Repo::set_reconcile_offset`], which writes the job's own position and
//! nothing else. No statement of this module writes `payments`, `orders` or `entitlements` (S-R5a), and nothing
//! here grants, revokes or refunds (S-R5b, S-R5c). Every Telegram string is bound through [`without_nul`], as the
//! payment path binds its own.

use crate::db::{Repo, without_nul};

/// One payment row as the reconciliation reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReconcilePayment {
    /// `telegram_payment_charge_id`, as stored.
    pub charge: String,
    /// The amount as recorded.
    pub amount: i64,
    /// When the payment was revoked, if it was.
    pub refunded_at: Option<i64>,
}

impl Repo {
    /// The payment rows of `charges` (one read; a charge `payments` does not hold simply has no row). `charges` is
    /// bound as one `text[]` parameter: no statement is built from its text.
    pub async fn reconcile_payments(
        &self,
        charges: &[String],
    ) -> Result<Vec<ReconcilePayment>, sqlx::Error> {
        let charges: Vec<String> = charges
            .iter()
            .map(|charge| without_nul(charge).into_owned())
            .collect();
        let rows: Vec<(String, i64, Option<i64>)> = sqlx::query_as(
            "SELECT telegram_payment_charge_id, amount, refunded_at FROM payments \
             WHERE telegram_payment_charge_id = ANY ($1)",
        )
        .bind(charges.as_slice())
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(charge, amount, refunded_at)| ReconcilePayment {
                charge,
                amount,
                refunded_at,
            })
            .collect())
    }

    /// Which of `charges` `unrecorded_refunds` holds: the refunds of charges `payments` does not hold (D2), already
    /// recorded. One read.
    pub async fn reconcile_unrecorded_refunds(
        &self,
        charges: &[String],
    ) -> Result<Vec<String>, sqlx::Error> {
        let charges: Vec<String> = charges
            .iter()
            .map(|charge| without_nul(charge).into_owned())
            .collect();
        sqlx::query_scalar("SELECT charge_id FROM unrecorded_refunds WHERE charge_id = ANY ($1)")
            .bind(charges.as_slice())
            .fetch_all(&self.pool)
            .await
    }

    /// Every payment row, for the full re-read's other direction: what the database holds and Telegram's list did
    /// not return. One read of the whole table; the session's `statement_timeout` bounds it.
    pub async fn reconcile_all_payments(&self) -> Result<Vec<ReconcilePayment>, sqlx::Error> {
        let rows: Vec<(String, i64, Option<i64>)> = sqlx::query_as(
            "SELECT telegram_payment_charge_id, amount, refunded_at FROM payments \
             ORDER BY telegram_payment_charge_id",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(charge, amount, refunded_at)| ReconcilePayment {
                charge,
                amount,
                refunded_at,
            })
            .collect())
    }

    /// The position the next tail read starts at: the number of transactions read from the start of Telegram's list.
    pub async fn reconcile_offset(&self) -> Result<i64, sqlx::Error> {
        sqlx::query_scalar("SELECT next_offset FROM reconcile_state WHERE id = 1")
            .fetch_one(&self.pool)
            .await
    }

    /// Stores the position the next tail read starts at, at `now`: the job's only write, in its own table. The
    /// caller passes `max(stored, offset)`, the offset it reached by pages it actually read, so the stored value
    /// never regresses: a full re-read that failed on its first page, or one that capped below the mark, leaves the
    /// mark as it was. The row is written on every path that got past the reads - an empty page, the page cap and a
    /// Bot API error included - and only a database error stops the write.
    pub async fn set_reconcile_offset(
        &self,
        next_offset: i64,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE reconcile_state SET next_offset = $1, updated_at = $2 WHERE id = 1")
            .bind(next_offset)
            .bind(now)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
