//! `POST /internal/validate` — pre-ingestion policy checks for a file description.
//!
//! Pure, deterministic rule evaluation (no I/O): the caller describes the file
//! it is about to store and receives a verdict with human-readable reasons.
//! An empty `reasons` list means the file may proceed.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::Json;
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::extract::json_body;
use crate::state::AppState;

/// Size limit applied when the request does not provide `max_size_mb`.
pub const DEFAULT_MAX_SIZE_MB: u64 = 100;
/// Maximum accepted filename length in bytes.
pub const MAX_FILENAME_BYTES: usize = 255;

/// Extensions that indicate executable or script content. When any of them
/// appears as a non-final extension segment of a multi-extension filename,
/// the double-extension rule fires (classic `report.pdf.exe` disguise).
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe", "dll", "bat", "cmd", "com", "pif", "scr", "hta", "cpl", "msi", "msp", "mst", "vbs",
    "vbe", "js", "jse", "wsf", "wsh", "ws", "ps1", "ps1xml", "ps2", "psc1", "lnk", "jar", "reg",
    "inf", "sh",
];

/// Windows reserved device names; rejected as stems to keep stored files safe
/// to write to disk on Windows mounts later.
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug, Deserialize)]
pub struct ValidateRequest {
    /// Original filename as provided by the uploader.
    pub filename: String,
    /// File size in bytes, as observed by the caller before this call.
    pub size: u64,
    /// MIME type the caller believes the file to have (cross-checked against
    /// the filename extension when both are known).
    #[serde(default)]
    pub mime_type: Option<String>,
    /// If present, the file extension must be one of these
    /// (case-insensitive, leading dots ignored).
    #[serde(default)]
    pub allowed_extensions: Option<Vec<String>>,
    /// Per-request size limit in MB; defaults to [`DEFAULT_MAX_SIZE_MB`].
    #[serde(default)]
    pub max_size_mb: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct ValidateResponse {
    /// True when no rule matched (the file may be ingested).
    pub allowed: bool,
    /// Human-readable reasons for the rejection; empty when allowed.
    pub reasons: Vec<String>,
}

pub async fn validate(
    State(state): State<Arc<AppState>>,
    req: Request,
) -> Result<Json<ValidateResponse>, ApiError> {
    let request: ValidateRequest = json_body(req, state.limits.max_body_bytes).await?;

    let max_size_mb = request.max_size_mb.unwrap_or(DEFAULT_MAX_SIZE_MB);
    let reasons = check_file(
        &request.filename,
        request.size,
        request.mime_type.as_deref(),
        request.allowed_extensions.as_deref(),
        max_size_mb,
    );
    let allowed = reasons.is_empty();

    tracing::info!(allowed, reasons = reasons.len(), "validation decision");

    Ok(Json(ValidateResponse { allowed, reasons }))
}

/// Evaluate all size/filename/extension rules and collect every violation.
pub fn check_file(
    filename: &str,
    size: u64,
    mime_type: Option<&str>,
    allowed_extensions: Option<&[String]>,
    max_size_mb: u64,
) -> Vec<String> {
    let mut reasons: Vec<String> = Vec::new();
    let trimmed = filename.trim();

    // ---- size ---------------------------------------------------------------
    let max_size_bytes = max_size_mb.saturating_mul(1024 * 1024);
    if size > max_size_bytes {
        reasons.push(format!(
            "file size {size} bytes exceeds the limit of {max_size_bytes} bytes ({max_size_mb} MB)"
        ));
    }

    // ---- filename sanitization ----------------------------------------------
    if trimmed.is_empty() {
        reasons.push("filename is empty".to_owned());
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        reasons.push("filename contains path separators".to_owned());
    }
    if trimmed.chars().any(char::is_control) {
        reasons.push("filename contains control characters".to_owned());
    }
    if trimmed.starts_with('.') {
        reasons.push("filename is hidden (starts with a dot)".to_owned());
    }
    if trimmed.len() > MAX_FILENAME_BYTES {
        reasons.push(format!(
            "filename exceeds the maximum length of {MAX_FILENAME_BYTES} bytes"
        ));
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        reasons.push(
            "filename ends with a dot or space, which Windows silently strips".to_owned(),
        );
    }

    let stem = match trimmed.split_once('.') {
        Some((stem, _)) => stem,
        None => trimmed,
    };
    if WINDOWS_RESERVED_NAMES.contains(&stem.to_ascii_lowercase().as_str()) {
        reasons.push(format!(
            "filename uses a reserved Windows device name ('{stem}')"
        ));
    }

    // ---- extension policy -----------------------------------------------------
    let ext = std::path::Path::new(trimmed)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase());

    if let Some(allowed) = allowed_extensions {
        let allowed: Vec<String> = allowed
            .iter()
            .map(|entry| entry.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|entry| !entry.is_empty())
            .collect();
        match ext.as_deref() {
            None => reasons.push(format!(
                "filename has no extension; allowed extensions: {}",
                allowed.join(", ")
            )),
            Some(ext) if !allowed.iter().any(|candidate| candidate == ext) => reasons.push(format!(
                "extension '.{ext}' is not allowed; allowed extensions: {}",
                allowed.join(", ")
            )),
            _ => {}
        }
    }

    // ---- double-extension disguise ---------------------------------------------
    let extension_segments: Vec<String> = trimmed
        .split('.')
        .skip(1) // skip the stem
        .map(|segment| segment.to_ascii_lowercase())
        .collect();
    if extension_segments.len() >= 2
        && extension_segments
            .iter()
            .any(|segment| EXECUTABLE_EXTENSIONS.contains(&segment.as_str()))
    {
        reasons.push(format!(
            "filename looks like a double-extension disguise ('{trimmed}'); the final extension should be the only one"
        ));
    }

    // ---- declared MIME vs filename extension ------------------------------------
    if let (Some(mime), Some(ext)) = (mime_type, ext.as_deref()) {
        let declared_essence = mime
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        // `application/octet-stream` means "unknown"; never flag it.
        if declared_essence != "application/octet-stream" {
            if let Some(guessed) = mime_guess::from_path(format!("x.{ext}")).first_raw() {
                let guessed_essence = guessed
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                if declared_essence != guessed_essence {
                    reasons.push(format!(
                        "declared MIME type '{declared_essence}' does not match the '.{ext}' extension (expected '{guessed_essence}')"
                    ));
                }
            }
        }
    }

    reasons
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(filename: &str, size: u64) -> Vec<String> {
        check_file(filename, size, None, None, 100)
    }

    #[test]
    fn good_file_passes() {
        assert!(check("report.pdf", 1024).is_empty());
        assert!(check("Archive_2024.tar.gz", 4096).is_empty());
    }

    #[test]
    fn oversized_file_is_rejected() {
        let reasons = check_file("report.pdf", 101 * 1024 * 1024, None, None, 100);
        assert!(
            reasons.iter().any(|r| r.contains("exceeds the limit")),
            "{reasons:?}"
        );
    }

    #[test]
    fn per_request_limit_is_applied() {
        let reasons = check_file("report.pdf", 2 * 1024 * 1024, None, None, 1);
        assert!(reasons.iter().any(|r| r.contains("1 MB")), "{reasons:?}");
    }

    #[test]
    fn allowlist_rejects_other_extensions() {
        let allowed = vec!["pdf".to_owned(), "docx".to_owned()];
        let reasons = check_file("notes.txt", 10, None, Some(&allowed), 100);
        assert!(reasons.iter().any(|r| r.contains("not allowed")), "{reasons:?}");
    }

    #[test]
    fn allowlist_matches_case_insensitively() {
        let allowed = vec![".PDF".to_owned()];
        assert!(check_file("Report.Pdf", 10, None, Some(&allowed), 100).is_empty());
    }

    #[test]
    fn allowlist_requires_an_extension() {
        let allowed = vec!["pdf".to_owned()];
        let reasons = check_file("README", 10, None, Some(&allowed), 100);
        assert!(reasons.iter().any(|r| r.contains("no extension")), "{reasons:?}");
    }

    #[test]
    fn path_traversal_and_separator_filenames_are_rejected() {
        for name in ["../etc/passwd.pdf", "a/b.pdf", "a\\b.pdf"] {
            let reasons = check(name, 10);
            assert!(
                reasons.iter().any(|r| r.contains("path separators")),
                "{name}: {reasons:?}"
            );
        }
    }

    #[test]
    fn control_characters_are_rejected() {
        let reasons = check("bad\u{0007}name.pdf", 10);
        assert!(
            reasons.iter().any(|r| r.contains("control characters")),
            "{reasons:?}"
        );
    }

    #[test]
    fn hidden_files_are_rejected() {
        let reasons = check(".env", 10);
        assert!(reasons.iter().any(|r| r.contains("hidden")), "{reasons:?}");
    }

    #[test]
    fn empty_filename_is_rejected() {
        for name in ["", "   "] {
            let reasons = check(name, 10);
            assert!(reasons.iter().any(|r| r.contains("empty")), "{name}: {reasons:?}");
        }
    }

    #[test]
    fn overly_long_filename_is_rejected() {
        let long_name = format!("{}.pdf", "a".repeat(300));
        let reasons = check(&long_name, 10);
        assert!(
            reasons.iter().any(|r| r.contains("maximum length")),
            "{reasons:?}"
        );
    }

    #[test]
    fn trailing_dot_or_space_is_rejected() {
        assert!(check("report.pdf.", 10).iter().any(|r| r.contains("dot or space")));
        assert!(check("report.pdf ", 10).iter().any(|r| r.contains("dot or space")));
    }

    #[test]
    fn reserved_windows_names_are_rejected() {
        let reasons = check("con.pdf", 10);
        assert!(
            reasons.iter().any(|r| r.contains("reserved Windows")),
            "{reasons:?}"
        );
    }

    #[test]
    fn double_extension_is_rejected() {
        let reasons = check("report.pdf.exe", 10);
        assert!(
            reasons.iter().any(|r| r.contains("double-extension")),
            "{reasons:?}"
        );
    }

    #[test]
    fn benign_chained_extensions_pass() {
        assert!(check("archive.tar.gz", 10).is_empty());
        assert!(check("backup.2024.tar.gz", 10).is_empty());
    }

    #[test]
    fn single_executable_extension_is_not_a_double_extension() {
        // A lone executable extension is an allowlist decision, not a disguise.
        assert!(check("setup.exe", 10).is_empty());
    }

    #[test]
    fn mime_mismatch_with_extension_is_rejected() {
        let reasons = check_file("report.pdf", 10, Some("image/png"), None, 100);
        assert!(
            reasons.iter().any(|r| r.contains("does not match")),
            "{reasons:?}"
        );
        // octet-stream means "unknown" and never mismatches.
        assert!(
            check_file("report.bin", 10, Some("application/octet-stream"), None, 100)
                .is_empty()
        );
    }
}
