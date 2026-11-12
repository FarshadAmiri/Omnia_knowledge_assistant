//! `POST /internal/fingerprint` — streaming hash + magic-byte sniffing of an upload.
//!
//! The raw body is consumed chunk-by-chunk, so large files are hashed in
//! constant memory: only a small sniffing prefix (512 bytes) is retained
//! alongside the running SHA-256 state. The caller supplies the original
//! filename as a query parameter; the response reports the digest, the
//! sniffed content kind/MIME, and whether the filename's extension disagrees
//! with the detected content.

use std::sync::Arc;

use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, Request, State};
use axum::Json;
use http_body_util::BodyExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::ApiError;
use crate::extract::content_length;
use crate::state::AppState;

/// Number of leading bytes retained from the body for magic-byte sniffing.
const SNIFF_PREFIX_LEN: usize = 512;

#[derive(Debug, Deserialize)]
pub struct FingerprintQuery {
    /// Original filename as provided by the uploader (optional).
    pub filename: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FingerprintResponse {
    /// Hex-encoded SHA-256 of the full body.
    pub sha256: String,
    /// Body size in bytes.
    pub size: u64,
    /// MIME type implied by the detected magic bytes.
    pub sniffed_mime: String,
    /// MIME type implied by the filename extension (via `mime_guess`), if the
    /// filename was provided and has a known extension.
    pub declared_mime: Option<String>,
    /// True when the filename extension promises a different content kind than
    /// the magic bytes show.
    pub extension_mismatch: bool,
    /// True for container formats (zip / gzip / tar) detected by magic bytes.
    pub is_archive: bool,
    /// Coarse content kind detected from the magic bytes.
    pub detected_kind: DetectedKind,
}

/// Coarse content kinds recognizable from the first bytes of a payload.
///
/// Office formats (docx/xlsx/pptx/odt/epub) are ZIP containers; they are
/// reported as [`DetectedKind::Zip`] and left to the caller to classify
/// further — their distinction requires reading inside the container.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DetectedKind {
    Empty,
    Pdf,
    Zip,
    Gzip,
    Tar,
    Png,
    Jpeg,
    Text,
    Binary,
}

impl DetectedKind {
    /// Best-guess MIME type for the detected kind.
    pub fn mime(self) -> &'static str {
        match self {
            Self::Empty => "application/x-empty",
            Self::Pdf => "application/pdf",
            Self::Zip => "application/zip",
            Self::Gzip => "application/gzip",
            Self::Tar => "application/x-tar",
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Text => "text/plain",
            Self::Binary => "application/octet-stream",
        }
    }

    /// Whether the kind is a container format that must be inspected before
    /// extraction.
    pub fn is_archive(self) -> bool {
        matches!(self, Self::Zip | Self::Gzip | Self::Tar)
    }
}

pub async fn fingerprint(
    State(state): State<Arc<AppState>>,
    query: Result<Query<FingerprintQuery>, QueryRejection>,
    req: Request,
) -> Result<Json<FingerprintResponse>, ApiError> {
    let limit = state.limits.max_body_bytes;

    // Fast rejection before touching the stream when Content-Length is declared.
    if let Some(len) = content_length(&req) {
        if len > limit as u64 {
            return Err(ApiError::payload_too_large(format!(
                "request body of {len} bytes exceeds the limit of {limit} bytes"
            )));
        }
    }

    let FingerprintQuery { filename } = query
        .map_err(|_| ApiError::validation_error("invalid query string"))?
        .0;

    let mut hasher = Sha256::new();
    let mut prefix: Vec<u8> = Vec::with_capacity(SNIFF_PREFIX_LEN);
    let mut size: u64 = 0;
    let mut body = req.into_body();

    // Stream the body: hash every chunk, retain only the sniffing prefix.
    while let Some(frame) = body.frame().await {
        let frame = frame
            .map_err(|err| ApiError::internal(format!("failed to read request body: {err}")))?;
        let Some(data) = frame.data_ref() else {
            continue; // non-data frame
        };

        size = size.saturating_add(u64::try_from(data.len()).unwrap_or(u64::MAX));
        if size > limit as u64 {
            return Err(ApiError::payload_too_large(format!(
                "request body exceeds the limit of {limit} bytes"
            )));
        }

        hasher.update(data);
        if prefix.len() < SNIFF_PREFIX_LEN {
            let take = (SNIFF_PREFIX_LEN - prefix.len()).min(data.len());
            prefix.extend_from_slice(&data[..take]);
        }
    }

    let kind = detect_kind(&prefix);
    let filename = filename.as_deref().unwrap_or("");
    let declared_mime = if filename.is_empty() {
        None
    } else {
        mime_guess::from_path(filename)
            .first_raw()
            .map(|raw| raw.to_owned())
    };

    tracing::info!(size, kind = ?kind, "fingerprinted upload");

    Ok(Json(FingerprintResponse {
        sha256: hex::encode(hasher.finalize()),
        size,
        sniffed_mime: kind.mime().to_owned(),
        declared_mime,
        extension_mismatch: extension_mismatch(filename, kind),
        is_archive: kind.is_archive(),
        detected_kind: kind,
    }))
}

/// Classify a payload by its leading bytes.
pub fn detect_kind(prefix: &[u8]) -> DetectedKind {
    if prefix.is_empty() {
        return DetectedKind::Empty;
    }
    if prefix.starts_with(b"%PDF-") {
        return DetectedKind::Pdf;
    }
    // ZIP local header, empty-archive and spanned-marker signatures alike are
    // treated as the zip container kind.
    if prefix.len() >= 4
        && (prefix.starts_with(b"PK\x03\x04")
            || prefix.starts_with(b"PK\x05\x06")
            || prefix.starts_with(b"PK\x07\x08"))
    {
        return DetectedKind::Zip;
    }
    if prefix.starts_with(&[0x1f, 0x8b]) {
        return DetectedKind::Gzip;
    }
    // POSIX/GNU tar: "ustar" at offset 257.
    if prefix.len() >= 262 && prefix[257..].starts_with(b"ustar") {
        return DetectedKind::Tar;
    }
    if prefix.starts_with(b"\x89PNG\r\n\x1a\n") {
        return DetectedKind::Png;
    }
    if prefix.starts_with(&[0xff, 0xd8, 0xff]) {
        return DetectedKind::Jpeg;
    }
    if looks_like_text(prefix) {
        return DetectedKind::Text;
    }
    DetectedKind::Binary
}

/// Heuristic: valid UTF-8 (allowing one truncated multi-byte tail at the end
/// of the prefix) without NUL bytes.
fn looks_like_text(prefix: &[u8]) -> bool {
    if prefix.contains(&0) {
        return false;
    }
    match std::str::from_utf8(prefix) {
        Ok(_) => true,
        Err(err) => err.error_len().is_none(), // truncated tail of the prefix only
    }
}

/// The content kind a filename extension promises, used for mismatch detection.
fn expected_kind_for_extension(ext: &str) -> Option<DetectedKind> {
    match ext {
        "pdf" => Some(DetectedKind::Pdf),
        // Office/ODF/EPUB/JAR are all zip containers; treat them as zip.
        "zip" | "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "epub" | "jar" => {
            Some(DetectedKind::Zip)
        }
        "gz" | "gzip" | "tgz" | "svgz" => Some(DetectedKind::Gzip),
        "tar" => Some(DetectedKind::Tar),
        "png" => Some(DetectedKind::Png),
        "jpg" | "jpeg" => Some(DetectedKind::Jpeg),
        "txt" | "md" | "csv" | "tsv" | "json" | "xml" | "html" | "htm" | "yaml" | "yml"
        | "log" | "rst" | "rs" | "py" | "js" | "ts" | "toml" | "ini" | "cfg" | "sql" => {
            Some(DetectedKind::Text)
        }
        _ => None,
    }
}

/// Compare the filename extension with the sniffed content kind.
///
/// Unknown extensions and empty payloads never count as a mismatch: the check
/// only fires when the extension makes a promise the content contradicts.
pub fn extension_mismatch(filename: &str, sniffed: DetectedKind) -> bool {
    if sniffed == DetectedKind::Empty {
        return false; // nothing to compare against
    }
    let ext = std::path::Path::new(filename)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase());
    let Some(ext) = ext else {
        return false; // no usable extension
    };
    match expected_kind_for_extension(&ext) {
        Some(expected) => expected != sniffed,
        None => false, // unknown extension: cannot judge
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_pdf_magic() {
        assert_eq!(detect_kind(b"%PDF-1.7\nrest of file"), DetectedKind::Pdf);
    }

    #[test]
    fn detects_zip_magic() {
        assert_eq!(detect_kind(b"PK\x03\x04rest of zip"), DetectedKind::Zip);
        assert_eq!(detect_kind(b"PK\x05\x06"), DetectedKind::Zip); // empty zip
        assert_eq!(detect_kind(b"PK\x07\x08"), DetectedKind::Zip); // spanned marker
    }

    #[test]
    fn detects_gzip_magic() {
        assert_eq!(
            detect_kind(&[0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]),
            DetectedKind::Gzip
        );
    }

    #[test]
    fn detects_tar_magic() {
        let mut bytes = vec![0u8; 300];
        bytes[257..262].copy_from_slice(b"ustar");
        assert_eq!(detect_kind(&bytes), DetectedKind::Tar);
    }

    #[test]
    fn detects_png_and_jpeg_magic() {
        assert_eq!(detect_kind(b"\x89PNG\r\n\x1a\nrest"), DetectedKind::Png);
        assert_eq!(
            detect_kind(&[0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
            DetectedKind::Jpeg
        );
    }

    #[test]
    fn detects_text_and_binary() {
        assert_eq!(detect_kind(b"plain ascii text"), DetectedKind::Text);
        assert_eq!(detect_kind(b"caf\xc3\xa9 utf-8 text"), DetectedKind::Text);
        assert_eq!(detect_kind(b"nul\x00byte"), DetectedKind::Binary);
        assert_eq!(detect_kind(&[0xff, 0xfe, 0x00, 0x00]), DetectedKind::Binary);
        assert_eq!(detect_kind(b""), DetectedKind::Empty);
    }

    #[test]
    fn truncated_utf8_tail_is_still_text() {
        // Multi-byte sequence cut exactly at the sniffing prefix boundary.
        let mut bytes = vec![b'a'; 511];
        bytes.push(0xc3);
        assert_eq!(detect_kind(&bytes), DetectedKind::Text);
    }

    #[test]
    fn extension_mismatch_rules() {
        assert!(!extension_mismatch("report.pdf", DetectedKind::Pdf));
        assert!(extension_mismatch("report.pdf", DetectedKind::Zip));
        // Office documents are zip containers, so zip content matches.
        assert!(!extension_mismatch("report.docx", DetectedKind::Zip));
        assert!(extension_mismatch("report.docx", DetectedKind::Pdf));
        assert!(!extension_mismatch("archive.gz", DetectedKind::Gzip));
        // Case-insensitive extension handling.
        assert!(!extension_mismatch("notes.TXT", DetectedKind::Text));
        // Unknown/missing extensions and empty payloads never mismatch.
        assert!(!extension_mismatch("noext", DetectedKind::Binary));
        assert!(!extension_mismatch("weird.qzx", DetectedKind::Pdf));
        assert!(!extension_mismatch("empty.pdf", DetectedKind::Empty));
    }
}
