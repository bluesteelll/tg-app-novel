# Deploy (fixture)

One process serves everything: `server serve` answers `/api`, the Telegram webhook and, with
`STATIC_DIR`, the built client.

The unit's `TimeoutStopSec` leaves room for the graceful drain of the in-flight requests and for both
background tasks: the automatic refund sweep that exists today and the nightly Star reconciliation that
R5 adds beside it.

The proxy's source address range is the value of `TRUSTED_PROXY_ADDRS`: the app's socket peer is the
loopback address the proxy connects from, so set `TRUSTED_PROXY_ADDRS=127.0.0.1/32`.
