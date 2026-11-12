//! Shared application state and resource limits.

use std::sync::Arc;

/// Immutable configuration shared by all handlers.
#[derive(Debug, Clone)]
pub struct AppState {
    /// Shared secret required in the `X-Internal-Token` header of every
    /// `/internal/*` request. Compared in constant time.
    pub internal_token: Arc<String>,
    /// Resource limits applied to requests and archive inspection.
    pub limits: Limits,
}

/// Resource limits. Body limits are enforced per received chunk, so a request
/// is rejected as soon as it crosses the boundary rather than after buffering.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Hard cap for any request body, in bytes (`MAX_BODY_MB`).
    pub max_body_bytes: usize,
    /// Cap on the sum of declared uncompressed entry sizes of an inspected
    /// archive, in bytes (`ARCHIVE_MAX_UNCOMPRESSED_MB`).
    pub archive_max_uncompressed_bytes: u64,
    /// Maximum number of central-directory entries per archive.
    pub archive_max_entries: usize,
    /// Maximum per-entry declared compression ratio.
    pub archive_max_compression_ratio: u64,
}
