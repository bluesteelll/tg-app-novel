# Deploy (fixture)

The first production deployment is a **single instance**: `server serve` holds the per-user share
window in memory and spawns one automatic refund sweep per process.

The unit's `TimeoutStopSec` leaves room for the graceful drain of the in-flight requests and for the
automatic refund sweep that exists today.

The proxy's source address range is the value of `TRUSTED_PROXY_ADDRS`: the app's socket peer is the
loopback address the proxy connects from, so set `TRUSTED_PROXY_ADDRS=127.0.0.1/32`.
