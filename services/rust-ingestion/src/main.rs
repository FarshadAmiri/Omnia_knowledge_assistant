//! NEXUS ingestion-support service entrypoint.
//!
//! Configuration comes from the environment (no CLI flags):
//!
//! | variable                       | default                      |
//! |--------------------------------|------------------------------|
//! | `PORT`                         | `8090`                       |
//! | `INTERNAL_TOKEN`               | *required*                   |
//! | `MAX_BODY_MB`                  | `512`                        |
//! | `ARCHIVE_MAX_UNCOMPRESSED_MB`  | `500`                        |
//! | `RUST_LOG`                     | `info,rust_ingestion=debug`  |

use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::Arc;

use rust_ingestion::archive::{MAX_ARCHIVE_ENTRIES, MAX_COMPRESSION_RATIO};
use rust_ingestion::routes::build_router;
use rust_ingestion::state::{AppState, Limits};

/// Parse an environment variable into `T`, falling back to `default` when the
/// variable is unset or unparseable.
fn env_parse<T: FromStr>(key: &str, default: T) -> T {
    match std::env::var(key) {
        Ok(raw) => match raw.trim().parse::<T>() {
            Ok(value) => value,
            Err(_) => {
                tracing::warn!(key, raw = %raw, "invalid value, using default");
                default
            }
        },
        Err(_) => default,
    }
}

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,rust_ingestion=debug"));
    tracing_subscriber::fmt().with_env_filter(filter).init();
}

#[tokio::main]
async fn main() {
    init_tracing();

    // The service is internal-only; without a shared secret it must not run.
    let internal_token = match std::env::var("INTERNAL_TOKEN") {
        Ok(token) if !token.trim().is_empty() => token,
        Ok(_) => {
            eprintln!("FATAL: INTERNAL_TOKEN is set but empty; refusing to start");
            std::process::exit(1);
        }
        Err(_) => {
            eprintln!("FATAL: INTERNAL_TOKEN environment variable is required (shared secret for internal callers)");
            std::process::exit(1);
        }
    };

    let port: u16 = env_parse("PORT", 8090);
    let max_body_mb: u64 = env_parse("MAX_BODY_MB", 512);
    let archive_max_uncompressed_mb: u64 = env_parse("ARCHIVE_MAX_UNCOMPRESSED_MB", 500);

    let limits = Limits {
        max_body_bytes: usize::try_from(max_body_mb.saturating_mul(1024 * 1024))
            .unwrap_or(usize::MAX),
        archive_max_uncompressed_bytes: archive_max_uncompressed_mb.saturating_mul(1024 * 1024),
        archive_max_entries: MAX_ARCHIVE_ENTRIES,
        archive_max_compression_ratio: MAX_COMPRESSION_RATIO,
    };

    let state = Arc::new(AppState {
        internal_token: Arc::new(internal_token),
        limits,
    });
    let app = build_router(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("FATAL: failed to bind {addr}: {err}");
            std::process::exit(1);
        }
    };

    tracing::info!(
        %addr,
        max_body_mb,
        archive_max_uncompressed_mb,
        "rust-ingestion listening"
    );

    if let Err(err) = axum::serve(listener, app).await {
        eprintln!("FATAL: server error: {err}");
        std::process::exit(1);
    }
}
