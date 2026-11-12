//! Router assembly: a public health probe plus token-gated internal endpoints.
//!
//! Layer order (outermost last): Trace → Timeout → DefaultBodyLimit → routes
//! (the auth middleware is a `route_layer` on the protected sub-router, so
//! unmatched paths still answer with the framework's 404, not 401).

use std::sync::Arc;
use std::time::Duration;

use axum::extract::DefaultBodyLimit;
use axum::middleware;
use axum::routing::{get, post};
use axum::{Json, Router};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;

use crate::archive;
use crate::auth;
use crate::fingerprint;
use crate::state::AppState;
use crate::validate;

/// Hard timeout for any single request, including body upload.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// Build the full application router. `state` carries the internal token and
/// the resource limits.
pub fn build_router(state: Arc<AppState>) -> Router {
    let protected = Router::new()
        .route("/internal/fingerprint", post(fingerprint::fingerprint))
        .route("/internal/validate", post(validate::validate))
        .route("/internal/inspect/archive", post(archive::inspect_archive))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            auth::require_internal_token,
        ));

    Router::new()
        .route("/healthz", get(healthz))
        .merge(protected)
        .layer(DefaultBodyLimit::max(state.limits.max_body_bytes))
        .layer(TimeoutLayer::new(REQUEST_TIMEOUT))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok" }))
}
