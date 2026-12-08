# Deploy (fixture)

The first production deployment is a **single instance**: `server serve` holds the per-user share
window in memory and spawns one automatic refund sweep per process.

The unit's `TimeoutStopSec` leaves room for the graceful drain of the in-flight requests and for both
background tasks: the automatic refund sweep that exists today and the nightly Star reconciliation that
R5 adds beside it.
