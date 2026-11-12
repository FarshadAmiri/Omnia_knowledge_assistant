//! `POST /internal/inspect/archive` — metadata-only zip safety inspection.
//!
//! The archive is parsed from its central directory only: no entry is ever
//! decompressed. All ratio/size checks rely on the *declared* sizes, which is
//! sufficient to refuse classic zip bombs and malicious entry paths before
//! the (Python) extraction step. The extractor must still enforce hard byte
//! counters while writing files — declared sizes are self-reported by the
//! archive and can lie (defense in depth).

use std::collections::HashSet;
use std::io::Cursor;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::Json;
use serde::Serialize;

use crate::error::ApiError;
use crate::extract::{collect_body_limited, content_length};
use crate::state::{AppState, Limits};

/// Maximum number of central-directory entries inspected in one archive.
pub const MAX_ARCHIVE_ENTRIES: usize = 10_000;
/// Maximum per-entry declared compression ratio (uncompressed / compressed).
pub const MAX_COMPRESSION_RATIO: u64 = 100;

#[derive(Debug, Serialize)]
pub struct ArchiveInspectionResponse {
    /// True when no entry or archive-level rule was violated.
    pub safe: bool,
    /// Archive-level reasons; per-entry detail lives in `entries`.
    pub reasons: Vec<String>,
    /// Number of entries found in the central directory.
    pub total_entries: usize,
    /// Sum of the declared uncompressed entry sizes.
    pub total_uncompressed_bytes: u64,
    /// Highest declared compression ratio among entries with a nonzero
    /// compressed size; `null` when no such entry exists.
    pub max_compression_ratio: Option<f64>,
    /// Per-entry report (empty when the entry-count limit was exceeded).
    pub entries: Vec<EntryInspection>,
    /// RFC 3339 UTC timestamp of the inspection (audit trail).
    pub inspected_at: String,
}

#[derive(Debug, Serialize)]
pub struct EntryInspection {
    /// Entry name exactly as stored in the archive (never sanitized).
    pub path: String,
    /// Declared uncompressed size in bytes.
    pub size: u64,
    /// Declared compressed size in bytes.
    pub compressed_size: u64,
    /// True when the entry name ends with '/'.
    pub is_dir: bool,
    /// True when the entry carries no safety flags.
    pub safe: bool,
    /// Safety flags: `absolute_path`, `backslash`, `traversal`, `drive_letter`,
    /// `name_contains_nul`, `symlink`, `high_compression_ratio`, `duplicate`.
    pub flags: Vec<String>,
}

pub async fn inspect_archive(
    State(state): State<Arc<AppState>>,
    req: Request,
) -> Result<Json<ArchiveInspectionResponse>, ApiError> {
    let limit = state.limits.max_body_bytes;
    if let Some(len) = content_length(&req) {
        if len > limit as u64 {
            return Err(ApiError::payload_too_large(format!(
                "request body of {len} bytes exceeds the limit of {limit} bytes"
            )));
        }
    }

    let bytes = collect_body_limited(req.into_body(), limit).await?;
    let report = inspect(&bytes, &state.limits)?;

    tracing::info!(
        safe = report.safe,
        entries = report.total_entries,
        total_uncompressed = report.total_uncompressed_bytes,
        "archive inspected"
    );

    Ok(Json(report))
}

/// Inspect an in-memory zip archive (metadata only — nothing is decompressed).
pub fn inspect(bytes: &[u8], limits: &Limits) -> Result<ArchiveInspectionResponse, ApiError> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|err| {
        ApiError::validation_error(format!("body is not a valid zip archive: {err}"))
    })?;

    let total_entries = archive.len();
    if total_entries > limits.archive_max_entries {
        // Refuse outright; do not enumerate (let alone serialize) an oversized
        // archive's entries.
        return Ok(ArchiveInspectionResponse {
            safe: false,
            reasons: vec![format!(
                "archive contains {total_entries} entries which exceeds the maximum of {}",
                limits.archive_max_entries
            )],
            total_entries,
            total_uncompressed_bytes: 0,
            max_compression_ratio: None,
            entries: Vec::new(),
            inspected_at: chrono::Utc::now().to_rfc3339(),
        });
    }

    let mut reasons: Vec<String> = Vec::new();
    let mut entries: Vec<EntryInspection> = Vec::with_capacity(total_entries);
    let mut seen_paths: HashSet<String> = HashSet::with_capacity(total_entries);
    let mut total_uncompressed: u64 = 0;
    let mut max_ratio: Option<f64> = None;

    for index in 0..total_entries {
        let file = archive
            .by_index_raw(index)
            .map_err(|err| {
                ApiError::validation_error(format!(
                    "corrupt zip central directory (entry {index}): {err}"
                ))
            })?;

        // `name()` returns the stored name verbatim (never sanitized) —
        // exactly what safety analysis needs.
        let path = file.name().to_owned();
        let size = file.size();
        let compressed_size = file.compressed_size();
        let is_dir = path.ends_with('/');

        let mut flags: Vec<String> = Vec::new();
        let mut safe = true;

        if path.starts_with('/') {
            flags.push("absolute_path".to_owned());
            safe = false;
        }
        if path.contains('\\') {
            flags.push("backslash".to_owned());
            safe = false;
        }
        if path.split('/').any(|segment| segment == "..") {
            flags.push("traversal".to_owned());
            safe = false;
        }
        if path.as_bytes().get(1) == Some(&b':') {
            // Drive-letter prefixes ("C:/...") and similar colon placements.
            flags.push("drive_letter".to_owned());
            safe = false;
        }
        if path.contains('\0') {
            flags.push("name_contains_nul".to_owned());
            safe = false;
        }
        // Symlinks: S_IFMT bits of the stored unix mode mark S_IFLNK entries.
        let is_symlink = file.is_symlink()
            || file
                .unix_mode()
                .map(|mode| (mode & 0o170_000) == 0o120_000)
                .unwrap_or(false);
        if is_symlink {
            flags.push("symlink".to_owned());
            safe = false;
        }
        if compressed_size > 0 && size > compressed_size {
            let ratio = size as f64 / compressed_size as f64;
            if ratio > limits.archive_max_compression_ratio as f64 {
                flags.push("high_compression_ratio".to_owned());
                safe = false;
            }
            if max_ratio.map_or(true, |current| ratio > current) {
                max_ratio = Some(ratio);
            }
        }
        if !seen_paths.insert(path.clone()) {
            flags.push("duplicate".to_owned());
            safe = false;
        }

        total_uncompressed = total_uncompressed.saturating_add(size);
        entries.push(EntryInspection {
            path,
            size,
            compressed_size,
            is_dir,
            safe,
            flags,
        });
    }

    if total_uncompressed > limits.archive_max_uncompressed_bytes {
        reasons.push(format!(
            "total uncompressed size {total_uncompressed} bytes exceeds the limit of {} bytes",
            limits.archive_max_uncompressed_bytes
        ));
    }

    let duplicates = entries
        .iter()
        .filter(|entry| entry.flags.iter().any(|flag| flag == "duplicate"))
        .count();
    if duplicates > 0 {
        reasons.push(format!("archive contains {duplicates} duplicate entry paths"));
    }

    let unsafe_entries = entries.iter().filter(|entry| !entry.safe).count();
    if unsafe_entries > 0 {
        reasons.push(format!("{unsafe_entries} entries failed safety checks"));
    }

    let safe = reasons.is_empty();
    Ok(ArchiveInspectionResponse {
        safe,
        reasons,
        total_entries,
        total_uncompressed_bytes: total_uncompressed,
        max_compression_ratio: max_ratio,
        entries,
        inspected_at: chrono::Utc::now().to_rfc3339(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn limits() -> Limits {
        Limits {
            max_body_bytes: 512 * 1024 * 1024,
            archive_max_uncompressed_bytes: 500 * 1024 * 1024,
            archive_max_entries: MAX_ARCHIVE_ENTRIES,
            archive_max_compression_ratio: MAX_COMPRESSION_RATIO,
        }
    }

    fn build_zip(
        build: impl FnOnce(
            &mut ZipWriter<Cursor<Vec<u8>>>,
        ) -> Result<(), Box<dyn std::error::Error>>,
    ) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        build(&mut writer).expect("test zip builder failed");
        writer
            .finish()
            .expect("test zip finish failed")
            .into_inner()
    }

    #[test]
    fn safe_zip_passes() {
        let bytes = build_zip(|w| {
            w.start_file("docs/readme.txt", SimpleFileOptions::default())?;
            w.write_all(b"hello nexus")?;
            w.start_file("data/notes.md", SimpleFileOptions::default())?;
            w.write_all(b"# notes")?;
            Ok(())
        });

        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(report.safe, "reasons: {:?}", report.reasons);
        assert_eq!(report.total_entries, 2);
        assert_eq!(report.total_uncompressed_bytes, 11 + 7);
        assert!(report.entries.iter().all(|entry| entry.flags.is_empty()));
        assert!(report.reasons.is_empty());
    }

    #[test]
    fn traversal_entry_is_unsafe() {
        let bytes = build_zip(|w| {
            w.start_file("../evil.txt", SimpleFileOptions::default())?;
            w.write_all(b"boom")?;
            Ok(())
        });

        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(!report.safe);
        assert_eq!(report.entries.len(), 1);
        assert!(
            report.entries[0].flags.iter().any(|f| f == "traversal"),
            "flags: {:?}",
            report.entries[0].flags
        );
        assert!(!report.entries[0].safe);
        assert!(report.reasons.iter().any(|r| r.contains("safety checks")));
    }

    #[test]
    fn symlink_entry_is_unsafe() {
        let bytes = build_zip(|w| {
            w.add_symlink("innocent.txt", "/etc/passwd", SimpleFileOptions::default())?;
            Ok(())
        });

        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(!report.safe);
        assert!(
            report.entries[0].flags.iter().any(|f| f == "symlink"),
            "flags: {:?}",
            report.entries[0].flags
        );
    }

    #[test]
    fn high_compression_ratio_is_flagged() {
        // 1 MiB of zeros deflates to ~1 KiB: declared ratio far above 100.
        let bytes = build_zip(|w| {
            w.start_file("zeros.bin", SimpleFileOptions::default())?;
            w.write_all(&vec![0u8; 1024 * 1024])?;
            Ok(())
        });

        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(!report.safe);
        assert!(
            report.entries[0]
                .flags
                .iter()
                .any(|f| f == "high_compression_ratio"),
            "flags: {:?}",
            report.entries[0].flags
        );
        assert!(report.max_compression_ratio.unwrap_or(0.0) > 100.0);
    }

    #[test]
    fn too_many_entries_are_refused() {
        let count = MAX_ARCHIVE_ENTRIES + 1;
        let bytes = build_zip(|w| {
            for i in 0..count {
                w.start_file(format!("f/{i}.txt"), SimpleFileOptions::default())?;
                w.write_all(b"x")?;
            }
            Ok(())
        });

        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(!report.safe);
        assert_eq!(report.total_entries, count);
        assert!(report.entries.is_empty());
        assert!(
            report.reasons.iter().any(|r| r.contains("exceeds the maximum")),
            "reasons: {:?}",
            report.reasons
        );
    }

    /// The zip writer refuses duplicate names, so build a minimal archive with
    /// two STORED entries of the same name by hand (valid central directory,
    /// crc left at 0 — metadata-only inspection never verifies CRCs).
    fn build_duplicate_zip() -> Vec<u8> {
        let name = b"dup.txt";
        let data = b"payload";
        let mut out: Vec<u8> = Vec::new();
        let mut offsets = [0u32; 2];

        for i in 0..2 {
            offsets[i] = out.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&0u16.to_le_bytes()); // stored
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0x5821u16.to_le_bytes()); // mod date 2024-01-01
            out.extend_from_slice(&0u32.to_le_bytes()); // crc
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra len
            out.extend_from_slice(name);
            out.extend_from_slice(data);
        }

        let cd_offset = out.len() as u32;
        let mut cd: Vec<u8> = Vec::new();
        for i in 0..2 {
            cd.extend_from_slice(b"PK\x01\x02");
            cd.extend_from_slice(&0x031eu16.to_le_bytes()); // made by unix
            cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
            cd.extend_from_slice(&0u16.to_le_bytes()); // flags
            cd.extend_from_slice(&0u16.to_le_bytes()); // stored
            cd.extend_from_slice(&0u16.to_le_bytes()); // mod time
            cd.extend_from_slice(&0x5821u16.to_le_bytes()); // mod date
            cd.extend_from_slice(&0u32.to_le_bytes()); // crc
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes()); // extra len
            cd.extend_from_slice(&0u16.to_le_bytes()); // comment len
            cd.extend_from_slice(&0u16.to_le_bytes()); // disk start
            cd.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
            cd.extend_from_slice(&0u32.to_le_bytes()); // external attrs
            cd.extend_from_slice(&offsets[i].to_le_bytes());
            cd.extend_from_slice(name);
        }
        let cd_size = cd.len() as u32;
        out.extend_from_slice(&cd);

        out.extend_from_slice(b"PK\x05\x06"); // EOCD
        out.extend_from_slice(&0u16.to_le_bytes()); // disk
        out.extend_from_slice(&0u16.to_le_bytes()); // cd disk
        out.extend_from_slice(&2u16.to_le_bytes()); // entries this disk
        out.extend_from_slice(&2u16.to_le_bytes()); // entries total
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // comment len
        out
    }

    #[test]
    fn duplicate_paths_are_flagged() {
        let bytes = build_duplicate_zip();
        let report = inspect(&bytes, &limits()).expect("inspection succeeds");
        assert!(!report.safe);
        assert_eq!(report.total_entries, 2);
        assert!(
            report.entries[1].flags.iter().any(|f| f == "duplicate"),
            "flags: {:?}",
            report.entries[1].flags
        );
        assert!(
            report.reasons.iter().any(|r| r.contains("duplicate")),
            "reasons: {:?}",
            report.reasons
        );
    }

    #[test]
    fn non_zip_body_is_a_validation_error() {
        let err = inspect(b"definitely not a zip", &limits()).expect_err("must reject");
        assert_eq!(err.code(), "validation_error");
    }

    #[test]
    fn oversized_uncompressed_total_is_refused() {
        let bytes = build_zip(|w| {
            // Declared size is what matters; write a small payload but the
            // writer computes real sizes, so instead rely on a tiny limit.
            w.start_file("big.bin", SimpleFileOptions::default())?;
            w.write_all(&vec![0u8; 4096])?;
            Ok(())
        });
        let tiny = Limits {
            archive_max_uncompressed_bytes: 1024,
            ..limits()
        };
        let report = inspect(&bytes, &tiny).expect("inspection succeeds");
        assert!(!report.safe);
        assert!(
            report
                .reasons
                .iter()
                .any(|r| r.contains("total uncompressed size")),
            "reasons: {:?}",
            report.reasons
        );
    }
}
