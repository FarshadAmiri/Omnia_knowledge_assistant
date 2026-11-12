//! End-to-end tests against the assembled router using
//! `tower::ServiceExt::oneshot` — no network listener is involved.

use std::io::{Cursor, Write};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::response::Response;
use axum::Router;
use rust_ingestion::archive::MAX_ARCHIVE_ENTRIES;
use rust_ingestion::routes::build_router;
use rust_ingestion::state::{AppState, Limits};
use sha2::{Digest, Sha256};
use tower::ServiceExt;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const TOKEN: &str = "integration-test-token";

fn test_app() -> Router {
    let limits = Limits {
        max_body_bytes: 8 * 1024 * 1024,
        archive_max_uncompressed_bytes: 64 * 1024 * 1024,
        archive_max_entries: MAX_ARCHIVE_ENTRIES,
        archive_max_compression_ratio: 100,
    };
    let state = Arc::new(AppState {
        internal_token: Arc::new(TOKEN.to_owned()),
        limits,
    });
    build_router(state)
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

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    token: Option<&str>,
    content_type: Option<&str>,
    body: Vec<u8>,
) -> Response {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        builder = builder.header("X-Internal-Token", token);
    }
    if let Some(content_type) = content_type {
        builder = builder.header(header::CONTENT_TYPE, content_type);
    }
    let request = builder.body(Body::from(body)).expect("static test request");
    app.clone()
        .oneshot(request)
        .await
        .expect("router service is infallible")
}

async fn json(response: Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), 16 * 1024 * 1024)
        .await
        .expect("response body buffered");
    serde_json::from_slice(&bytes).expect("response body is JSON")
}

// ---------------------------------------------------------------------------
// health + auth
// ---------------------------------------------------------------------------

#[tokio::test]
async fn healthz_requires_no_auth() {
    let app = test_app();
    let response = call(&app, "GET", "/healthz", None, None, Vec::new()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn missing_internal_token_is_rejected() {
    let app = test_app();
    let response = call(
        &app,
        "POST",
        "/internal/validate",
        None,
        Some("application/json"),
        Vec::new(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "unauthorized");
}

#[tokio::test]
async fn wrong_internal_token_is_rejected() {
    let app = test_app();
    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some("wrong-token"),
        Some("application/json"),
        Vec::new(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "unauthorized");
}

#[tokio::test]
async fn correct_token_with_bad_json_is_a_validation_error() {
    let app = test_app();
    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        b"{not json".to_vec(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "validation_error");
}

// ---------------------------------------------------------------------------
// fingerprint
// ---------------------------------------------------------------------------

#[tokio::test]
async fn fingerprints_a_pdf_payload() {
    let app = test_app();
    let payload = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n".to_vec();

    let response = call(
        &app,
        "POST",
        "/internal/fingerprint?filename=report.pdf",
        Some(TOKEN),
        Some("application/octet-stream"),
        payload.clone(),
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;

    let mut hasher = Sha256::new();
    hasher.update(&payload);
    let expected_sha = hex::encode(hasher.finalize());

    assert_eq!(body["sha256"], expected_sha.as_str());
    assert_eq!(body["size"], payload.len() as u64);
    assert_eq!(body["sniffed_mime"], "application/pdf");
    assert_eq!(body["declared_mime"], "application/pdf");
    assert_eq!(body["extension_mismatch"], false);
    assert_eq!(body["is_archive"], false);
    assert_eq!(body["detected_kind"], "pdf");
}

#[tokio::test]
async fn fingerprint_flags_extension_mismatch() {
    let app = test_app();
    let payload = build_zip(|w| {
        w.start_file("inner.txt", SimpleFileOptions::default())?;
        w.write_all(b"zip content")?;
        Ok(())
    });

    let response = call(
        &app,
        "POST",
        "/internal/fingerprint?filename=report.pdf",
        Some(TOKEN),
        Some("application/octet-stream"),
        payload,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["detected_kind"], "zip");
    assert_eq!(body["is_archive"], true);
    assert_eq!(body["extension_mismatch"], true);
    assert_eq!(body["declared_mime"], "application/pdf");
    assert_eq!(body["sniffed_mime"], "application/zip");
}

#[tokio::test]
async fn fingerprint_detects_gzip_as_archive() {
    let app = test_app();
    let response = call(
        &app,
        "POST",
        "/internal/fingerprint?filename=archive.gz",
        Some(TOKEN),
        Some("application/octet-stream"),
        vec![0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 3],
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["detected_kind"], "gzip");
    assert_eq!(body["is_archive"], true);
    assert_eq!(body["extension_mismatch"], false);
}

#[tokio::test]
async fn fingerprint_rejects_oversized_bodies() {
    let app = test_app();
    // test_app() allows 8 MiB; send 9 MiB, exceeding it mid-stream.
    let payload = vec![0u8; 9 * 1024 * 1024];
    let response = call(
        &app,
        "POST",
        "/internal/fingerprint",
        Some(TOKEN),
        Some("application/octet-stream"),
        payload,
    )
    .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "payload_too_large");
}

// ---------------------------------------------------------------------------
// validate
// ---------------------------------------------------------------------------

#[tokio::test]
async fn validate_accepts_a_compliant_file() {
    let app = test_app();
    let body = serde_json::json!({
        "filename": "report.pdf",
        "size": 1024,
        "mime_type": "application/pdf",
        "allowed_extensions": ["pdf", "docx"],
        "max_size_mb": 10
    })
    .to_string()
    .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], true);
    assert_eq!(body["reasons"], serde_json::json!([]));
}

#[tokio::test]
async fn validate_rejects_oversized_files() {
    let app = test_app();
    let body = serde_json::json!({
        "filename": "big.pdf",
        "size": 20 * 1024 * 1024,
        "max_size_mb": 10
    })
    .to_string()
    .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], false);
    assert!(
        body["reasons"][0].as_str().expect("reason string").contains("exceeds the limit"),
        "reasons: {:?}",
        body["reasons"]
    );
}

#[tokio::test]
async fn validate_rejects_disallowed_extensions() {
    let app = test_app();
    let body = serde_json::json!({
        "filename": "notes.txt",
        "size": 10,
        "allowed_extensions": ["pdf"]
    })
    .to_string()
    .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], false);
    assert!(
        body["reasons"][0].as_str().expect("reason string").contains("not allowed"),
        "reasons: {:?}",
        body["reasons"]
    );
}

#[tokio::test]
async fn validate_rejects_path_traversal_filenames() {
    let app = test_app();
    let body = serde_json::json!({
        "filename": "../etc/passwd.pdf",
        "size": 10
    })
    .to_string()
    .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], false);
    assert!(
        body["reasons"][0]
            .as_str()
            .expect("reason string")
            .contains("path separators"),
        "reasons: {:?}",
        body["reasons"]
    );
}

#[tokio::test]
async fn validate_rejects_double_extensions() {
    let app = test_app();
    let body = serde_json::json!({
        "filename": "report.pdf.exe",
        "size": 10
    })
    .to_string()
    .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], false);
    assert!(
        body["reasons"][0]
            .as_str()
            .expect("reason string")
            .contains("double-extension"),
        "reasons: {:?}",
        body["reasons"]
    );
}

#[tokio::test]
async fn validate_rejects_hidden_files() {
    let app = test_app();
    let body = serde_json::json!({ "filename": ".env", "size": 10 })
        .to_string()
        .into_bytes();

    let response = call(
        &app,
        "POST",
        "/internal/validate",
        Some(TOKEN),
        Some("application/json"),
        body,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["allowed"], false);
    assert!(
        body["reasons"][0].as_str().expect("reason string").contains("hidden"),
        "reasons: {:?}",
        body["reasons"]
    );
}

// ---------------------------------------------------------------------------
// archive inspection
// ---------------------------------------------------------------------------

#[tokio::test]
async fn archive_inspection_accepts_a_safe_zip() {
    let app = test_app();
    let payload = build_zip(|w| {
        w.start_file("docs/readme.txt", SimpleFileOptions::default())?;
        w.write_all(b"hello nexus")?;
        w.start_file("data/notes.md", SimpleFileOptions::default())?;
        w.write_all(b"# notes")?;
        Ok(())
    });

    let response = call(
        &app,
        "POST",
        "/internal/inspect/archive",
        Some(TOKEN),
        Some("application/zip"),
        payload,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["safe"], true);
    assert_eq!(body["total_entries"], 2);
    assert_eq!(body["entries"][0]["path"], "docs/readme.txt");
    assert_eq!(body["entries"][0]["flags"], serde_json::json!([]));
    assert_eq!(body["entries"][0]["is_dir"], false);
    assert_eq!(body["entries"][0]["safe"], true);
}

#[tokio::test]
async fn archive_inspection_flags_path_traversal() {
    let app = test_app();
    let payload = build_zip(|w| {
        w.start_file("../evil.txt", SimpleFileOptions::default())?;
        w.write_all(b"boom")?;
        Ok(())
    });

    let response = call(
        &app,
        "POST",
        "/internal/inspect/archive",
        Some(TOKEN),
        Some("application/zip"),
        payload,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["safe"], false);
    assert_eq!(body["entries"][0]["path"], "../evil.txt");
    assert_eq!(body["entries"][0]["safe"], false);
    let flags = body["entries"][0]["flags"].as_array().expect("flags array");
    assert!(
        flags.iter().any(|f| f.as_str() == Some("traversal")),
        "flags: {flags:?}"
    );
}

#[tokio::test]
async fn archive_inspection_flags_high_compression_ratios() {
    let app = test_app();
    let payload = build_zip(|w| {
        // 1 MiB of zeros deflates to ~1 KiB: declared ratio far above 100.
        w.start_file("zeros.bin", SimpleFileOptions::default())?;
        w.write_all(&vec![0u8; 1024 * 1024])?;
        Ok(())
    });

    let response = call(
        &app,
        "POST",
        "/internal/inspect/archive",
        Some(TOKEN),
        Some("application/zip"),
        payload,
    )
    .await;

    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["safe"], false);
    let flags = body["entries"][0]["flags"].as_array().expect("flags array");
    assert!(
        flags.iter().any(|f| f.as_str() == Some("high_compression_ratio")),
        "flags: {flags:?}"
    );
    assert!(body["max_compression_ratio"].as_f64().expect("ratio") > 100.0);
}

#[tokio::test]
async fn archive_inspection_rejects_non_zip_bodies() {
    let app = test_app();
    let response = call(
        &app,
        "POST",
        "/internal/inspect/archive",
        Some(TOKEN),
        Some("application/zip"),
        b"definitely not a zip".to_vec(),
    )
    .await;

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = json(response).await;
    assert_eq!(body["error"]["code"], "validation_error");
}
