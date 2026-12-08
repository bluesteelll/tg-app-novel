//! Each request span carries a fresh server-generated trace id. A client may supply a separate id for the response.
//! Publicly cacheable responses omit both headers because a shared cache can replay them to another reader.

use axum::extract::Request;
use axum::http::header::CACHE_CONTROL;
use axum::http::{HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use tracing::Instrument;

/// A caller-supplied correlation id, echoed when well formed on responses outside shared caches.
pub const REQUEST_ID_HEADER: &str = "x-request-id";

/// The server-generated id used to correlate a response with its request span.
pub const TRACE_ID_HEADER: &str = "x-trace-id";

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

fn accepted_id(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|id| is_well_formed(id))
}

/// The id for the caller, accepting a well-formed inbound value or generating a replacement.
pub fn id_of(headers: &HeaderMap) -> String {
    accepted_id(headers).map_or_else(generate, str::to_owned)
}

fn has_public_directive(value: &HeaderValue) -> bool {
    // Extension directives can contain quoted commas and escaped quotes.
    let mut quoted = false;
    let mut escaped = false;
    value
        .as_bytes()
        .split(|byte| {
            match *byte {
                _ if escaped => escaped = false,
                b'\\' if quoted => escaped = true,
                b'"' => quoted = !quoted,
                b',' if !quoted => return true,
                _ => {}
            }
            false
        })
        .any(|directive| directive.trim_ascii().eq_ignore_ascii_case(b"public"))
}

/// Runs the request inside its server trace and exposes correlation headers when the response permits them.
pub async fn layer(req: Request, next: Next) -> Response {
    let trace_id = generate();
    let request_id = HeaderValue::from_str(accepted_id(req.headers()).unwrap_or(&trace_id))
        .expect("invariant: validated and generated ids are visible ASCII");
    let span = tracing::info_span!("request", trace_id = %trace_id);
    let mut response = next.run(req).instrument(span).await;
    let headers = response.headers_mut();
    if headers
        .get_all(CACHE_CONTROL)
        .iter()
        .any(has_public_directive)
    {
        headers.remove(REQUEST_ID_HEADER);
        headers.remove(TRACE_ID_HEADER);
    } else {
        headers.insert(REQUEST_ID_HEADER, request_id);
        headers.insert(
            TRACE_ID_HEADER,
            HeaderValue::from_str(&trace_id)
                .expect("invariant: generated trace ids are hexadecimal"),
        );
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_is_a_case_insensitive_cache_control_directive() {
        for (value, public) in [
            ("max-age=300, PuBlIc ", true),
            ("private, x-public", false),
            (r#"example="a, public, b", private"#, false),
            (r#"example="a\", public, b", PUBLIC"#, true),
        ] {
            assert_eq!(
                has_public_directive(&HeaderValue::from_static(value)),
                public,
                "{value}"
            );
        }
    }
}
