//! NEXUS ingestion-support service (library).
//!
//! A focused, internal HTTP component of the NEXUS platform. It performs the
//! CPU-sensitive and security-sensitive parts of file ingestion:
//!
//! * streaming SHA-256 fingerprinting and magic-byte sniffing,
//! * policy validation of filename/size/extension before storage,
//! * metadata-only zip safety inspection (zip-bomb and path-traversal defense).
//!
//! Document parsing itself is intentionally left to the Python ingestion
//! worker; this service only decides whether a payload may proceed. Every
//! endpoint answers with either a JSON result or the shared error envelope
//! `{"error": {"code", "message"}}` (see [`error::ApiError`]).

pub mod archive;
pub mod auth;
pub mod error;
pub mod extract;
pub mod fingerprint;
pub mod routes;
pub mod state;
pub mod validate;
