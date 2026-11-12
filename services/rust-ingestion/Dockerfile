# ---- Build stage -----------------------------------------------------------
FROM rust:1.88-slim AS builder
WORKDIR /build

# Manifests first so dependency compilation is layer-cached.
COPY Cargo.toml ./

# Compile dependencies against stub sources; this layer is reused until
# Cargo.toml changes. (No Cargo.lock is committed, so `cargo build` generates
# one here and it persists for the second build.)
RUN mkdir -p src \
 && echo "" > src/lib.rs \
 && echo "fn main() {}" > src/main.rs \
 && cargo build --release

# Real sources: only the (fast) workspace crates rebuild in this layer.
COPY src ./src
RUN touch src/lib.rs src/main.rs && cargo build --release

# ---- Runtime stage ---------------------------------------------------------
FROM debian:bookworm-slim

COPY --from=builder /build/target/release/rust-ingestion /usr/local/bin/rust-ingestion

ENV PORT=8090
EXPOSE 8090

# Unprivileged user (nonroot UID); INTERNAL_TOKEN must be injected by the
# orchestrator — the process refuses to start without it.
USER 65532:65532

ENTRYPOINT ["/usr/local/bin/rust-ingestion"]
