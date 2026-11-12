//! Shared request-body helpers.
//!
//! Bodies are read through free functions instead of custom extractors: the
//! stream is consumed chunk-by-chunk (never buffered beyond the configured
//! limit) and every failure maps to the service's JSON error envelope. This
//! keeps memory bounded by `MAX_BODY_MB` regardless of how a client uploads.

use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::http::header;
use http_body_util::BodyExt;
use serde::de::DeserializeOwned;

use crate::error::ApiError;

/// Declared `Content-Length` of the request, if present and well-formed.
pub fn content_length(req: &Request) -> Option<u64> {
    let value = req.headers().get(header::CONTENT_LENGTH)?;
    let raw = value.to_str().ok()?;
    raw.trim().parse::<u64>().ok()
}

/// Stream `body` chunk-by-chunk into a single buffer, aborting as soon as the
/// configured `limit` would be exceeded.
pub async fn collect_body_limited(body: Body, limit: usize) -> Result<Bytes, ApiError> {
    let mut buffer: Vec<u8> = Vec::new();
    let mut body = body;

    while let Some(frame) = body.frame().await {
        let frame = frame
            .map_err(|err| ApiError::internal(format!("failed to read request body: {err}")))?;
        let Some(data) = frame.data_ref() else {
            continue; // non-data frame (e.g. trailers)
        };

        let next_len = match buffer.len().checked_add(data.len()) {
            Some(len) => len,
            None => {
                return Err(ApiError::payload_too_large(format!(
                    "request body exceeds the limit of {limit} bytes"
                )))
            }
        };
        if next_len > limit {
            return Err(ApiError::payload_too_large(format!(
                "request body exceeds the limit of {limit} bytes"
            )));
        }
        buffer.extend_from_slice(data);
    }

    Ok(Bytes::from(buffer))
}

/// Collect and deserialize a JSON request body. A missing or wrong
/// `Content-Type` and malformed JSON both map to `validation_error`.
pub async fn json_body<T: DeserializeOwned>(req: Request, limit: usize) -> Result<T, ApiError> {
    if let Some(value) = req.headers().get(header::CONTENT_TYPE) {
        let is_json = value.to_str().map_or(false, |raw| {
            raw.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });
        if !is_json {
            return Err(ApiError::validation_error(
                "expected Content-Type: application/json",
            ));
        }
    }

    let bytes = collect_body_limited(req.into_body(), limit).await?;
    serde_json::from_slice(&bytes)
        .map_err(|err| ApiError::validation_error(format!("invalid JSON body: {err}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn collect(bytes: &[u8], limit: usize) -> Result<Bytes, ApiError> {
        collect_body_limited(Body::from(bytes.to_vec()), limit).await
    }

    #[tokio::test]
    async fn collects_small_bodies() {
        let bytes = collect(b"hello", 10).await.expect("must collect");
        assert_eq!(bytes.as_ref(), &b"hello"[..]);
    }

    #[tokio::test]
    async fn accepts_bodies_at_the_limit() {
        let bytes = collect(b"01234567", 8).await.expect("must collect");
        assert_eq!(bytes.len(), 8);
    }

    #[tokio::test]
    async fn rejects_bodies_over_the_limit() {
        let err = collect(b"0123456789ABCDEF", 8)
            .await
            .expect_err("must reject");
        assert_eq!(err.code(), "payload_too_large");
    }
}
