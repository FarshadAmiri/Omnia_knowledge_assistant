//! Unified error type rendered as the service's JSON error envelope.
//!
//! Every failure on a request path is expressed as an [`ApiError`]; handlers
//! return `Result<Json<T>, ApiError>` and middleware may return
//! `Result<Response, ApiError>`, so clients always receive:
//!
//! ```json
//! { "error": { "code": "...", "message": "..." } }
//! ```

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// Missing or invalid `X-Internal-Token` (HTTP 401).
    #[error("{0}")]
    Unauthorized(String),
    /// Request body exceeded the configured limit (HTTP 413).
    #[error("{0}")]
    PayloadTooLarge(String),
    /// Malformed request: bad JSON, invalid query, non-zip body, ... (HTTP 400).
    #[error("{0}")]
    ValidationError(String),
    /// Unexpected server-side failure (HTTP 500).
    #[error("{0}")]
    Internal(String),
}

impl ApiError {
    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::Unauthorized(message.into())
    }

    pub fn payload_too_large(message: impl Into<String>) -> Self {
        Self::PayloadTooLarge(message.into())
    }

    pub fn validation_error(message: impl Into<String>) -> Self {
        Self::ValidationError(message.into())
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }

    /// Machine-readable error code used in the JSON envelope.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unauthorized(_) => "unauthorized",
            Self::PayloadTooLarge(_) => "payload_too_large",
            Self::ValidationError(_) => "validation_error",
            Self::Internal(_) => "internal_error",
        }
    }

    /// HTTP status the error is rendered with.
    pub fn status(&self) -> StatusCode {
        match self {
            Self::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            Self::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            Self::ValidationError(_) => StatusCode::BAD_REQUEST,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        if let Self::Internal(message) = &self {
            tracing::error!(code = self.code(), message = %message, "internal error");
        }

        let body = serde_json::json!({
            "error": {
                "code": self.code(),
                "message": self.to_string(),
            }
        });

        (self.status(), Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_map_to_expected_statuses() {
        assert_eq!(ApiError::unauthorized("x").status(), StatusCode::UNAUTHORIZED);
        assert_eq!(ApiError::unauthorized("x").code(), "unauthorized");
        assert_eq!(
            ApiError::payload_too_large("x").status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(ApiError::payload_too_large("x").code(), "payload_too_large");
        assert_eq!(
            ApiError::validation_error("x").status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(ApiError::validation_error("x").code(), "validation_error");
        assert_eq!(
            ApiError::internal("x").status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        assert_eq!(ApiError::internal("x").code(), "internal_error");
    }
}
