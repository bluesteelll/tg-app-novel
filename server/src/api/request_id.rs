//! The request id: an inbound `x-request-id` is accepted only when it is well formed, otherwise one is generated.
//! It is echoed on every response of `/api` and carried in a tracing span, so every log line of a request names it.
//!
//! The id never carries the token: an accepted id is 1..=[`MAX_LEN`] characters of a fixed alphabet, and a session
//! token (`v1.<user>.<exp>.<64 hex>`) is always longer, so a token sent as an id is replaced, never echoed.

use axum::extract::Request;
use axum::http::{HeaderMap, HeaderName, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use tracing::Instrument;

/// The header the id travels in, inbound and outbound.
pub const REQUEST_ID_HEADER: &str = "x-request-id";

/// The longest accepted inbound id. A session token is always longer, so it can never pass as one.
const MAX_LEN: usize = 64;

/// Whether `id` may be echoed: 1..=[`MAX_LEN`] characters of `A-Z a-z 0-9 . _ -`.
pub fn is_well_formed(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// A generated id: 32 lower-case hex characters of 16 OS-random bytes.
pub fn generate() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect(
        "invariant: the OS random source works (ProcessPrng on Windows 10+ is documented never to fail)",
    );
    hex::encode(bytes)
}

/// The id of a request with `headers`: the inbound one when it is well formed, a generated one otherwise.
pub fn id_of(headers: &HeaderMap) -> String {
    headers
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|id| is_well_formed(id))
        .map_or_else(generate, str::to_owned)
}

/// Accepts or generates the id, runs the request inside a span that carries it, and echoes it on the response.
pub async fn layer(req: Request, next: Next) -> Response {
    let id = id_of(req.headers());
    let span = tracing::info_span!("request", request_id = %id);
    let mut response = next.run(req).instrument(span).await;
    // A well-formed id is visible ASCII, so it always builds a header value.
    if let Ok(value) = HeaderValue::from_str(&id) {
        response
            .headers_mut()
            .insert(HeaderName::from_static(REQUEST_ID_HEADER), value);
    }
    response
}
