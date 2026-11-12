//! Internal authentication: an `X-Internal-Token` gate for the `/internal/*`
//! routes, applied via `axum::middleware::from_fn_with_state`.
//!
//! The comparison is constant-time over the token bytes so that response
//! timing does not reveal how many leading characters of the configured
//! secret were guessed correctly. (The length check does leak the length,
//! which is acceptable for a shared-secret gate.)

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::Response;

use crate::error::ApiError;
use crate::state::AppState;

/// Header carrying the shared secret on internal calls.
pub const INTERNAL_TOKEN_HEADER: &str = "X-Internal-Token";

/// Tower middleware rejecting requests without a valid internal token.
pub async fn require_internal_token(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let provided = headers
        .get(INTERNAL_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok());

    let authorized = provided
        .map(|candidate| {
            constant_time_eq(candidate.as_bytes(), state.internal_token.as_bytes())
        })
        .unwrap_or(false);

    if !authorized {
        tracing::warn!("request rejected: missing or invalid X-Internal-Token");
        return Err(ApiError::unauthorized(
            "missing or invalid X-Internal-Token header",
        ));
    }

    Ok(next.run(req).await)
}

/// Length-checked, constant-time equality over byte slices.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::constant_time_eq;

    #[test]
    fn equal_tokens_match() {
        assert!(constant_time_eq(b"secret-1", b"secret-1"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn different_tokens_do_not_match() {
        assert!(!constant_time_eq(b"secret-1", b"secret-2"));
        assert!(!constant_time_eq(b"", b"secret"));
        assert!(!constant_time_eq(b"secret", b""));
        assert!(!constant_time_eq(b"secret-1", b"secret-11"));
    }
}
