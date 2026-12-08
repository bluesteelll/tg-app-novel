//! The Stars reconciliation (R5, cut 4.7): a nightly READ-ONLY comparison of what Telegram's `getStarTransactions`
//! returns with what `payments` and `unrecorded_refunds` hold. It reports every difference to the admins and to the
//! log; it grants nothing, writes no payment, order or entitlement row, and never triggers a refund (STOP rows
//! S-R5a, S-R5b, S-R5c).
//!
//! **The comparison itself is not in this commit.** This is the lane's RED commit: the seam (`BotGateway`'s
//! `star_transactions`, its four implementors, the module's read layer and its state table) and the seven red-first
//! tests are here, and every one of those tests fails against this `run_once`, which reads nothing, reports nothing
//! and sends nothing. The walk, the comparison and the admin alert land in the next commit.

/// Which read a run does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// From the stored position to the end of Telegram's list: the nightly read.
    Tail,
    /// From the first transaction: the scheduled full re-read, which is the only mode that sees a transaction at or
    /// before the stored position (cut 11.6 I5).
    Full,
}

/// One difference between Telegram and the database. A finding is a REPORT, never an action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Finding {
    /// Telegram has an incoming charge `payments` does not hold.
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
    /// How many findings the admin alert could not carry (the full list stays in the log).
    pub omitted_from_alert: usize,
}

/// One reconciliation run: reads nothing yet, reports nothing, sends nothing.
pub async fn run_once(_st: &crate::AppState, _mode: Mode) -> Result<ReconcileReport, sqlx::Error> {
    Ok(ReconcileReport::default())
}
