# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Reimg in a single container: API + worker in one image.
#
# The upstream image builds libvips, libheif, libde265, cgif, quantizr, and
# SVT-AV1 from pinned sources in two separate containers (api / worker).
# This Dockerfile trades that build for Debian's packaged libvips and runs
# both processes in one container, so `docker compose up -d --build` is quick
# and needs nothing beyond a stock Docker. The Unix socket between API and
# worker still works (same directory), and the per-job sandbox (Landlock,
# seccomp, rlimits) is untouched — but the worker shares the container's
# network namespace instead of having none, and the pinned codec versions
# from deploy/docker/worker.Dockerfile are replaced by Debian's.

# --- Web UI ---------------------------------------------------------------
FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS web
ENV npm_config_ignore_scripts=true
RUN npm install --global pnpm@12.28.0
WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

# --- VTracer static library ------------------------------------------------
# Tests are not run here: they run in deploy/docker/worker.Dockerfile and
# in the Rust CI, keeping this single-image build quick.
FROM rust:1.100.0-trixie@sha256:e84068000361bf3d4a5ba2b7647f62893528b1eb9f847d7a23b493f5ce8ea254 AS vtracer
WORKDIR /src/native/vtracer
COPY native/vtracer/Cargo.toml native/vtracer/Cargo.lock ./
COPY native/vtracer/src/ src/
RUN cargo build --release --locked

# --- Go binaries ----------------------------------------------------------
FROM golang:1.27.5-trixie@sha256:523e75d7317f946a01ec5c2be132f9b54a7440a23c82cc1c05410652921e8001 AS build
ENV GOTOOLCHAIN=local
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        gcc libc6-dev pkg-config libvips-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY --from=vtracer /src/native/vtracer/target/release/libreimg_vtracer.a native/vtracer/target/release/
COPY --from=web /src/internal/ui/dist/ internal/ui/dist/
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -trimpath \
      -ldflags="-s -w -X github.com/benerages/pixsheaf/internal/version.Version=${VERSION}" \
      -o /out/pixsheaf-api ./cmd/pixsheaf-api \
 && CGO_ENABLED=1 GOFLAGS=-tags=vips go build -trimpath \
      -ldflags="-s -w -X github.com/benerages/pixsheaf/internal/version.Version=${VERSION}" \
      -o /out/pixsheaf-worker ./cmd/pixsheaf-worker

# --- Runtime --------------------------------------------------------------
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ENV VIPS_BLOCK_UNTRUSTED=1 \
    PIXSHEAF_LISTEN_ADDR=:8080
# Use libaom for AVIF: Debian's SVT-AV1 plugin allocates several GiB for
# images of a few megapixels, while libaom stays well within the default
# PIXSHEAF_JOB_MEMORY_MB limit.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        libvips42t64 \
        libheif-plugin-aomenc \
        libheif-plugin-dav1d \
        libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pixsheaf \
    && useradd --uid 10001 --gid pixsheaf --no-create-home --shell /usr/sbin/nologin pixsheaf \
    && mkdir -p /run/pixsheaf /tmp/pixsheaf \
    && chown -R pixsheaf:pixsheaf /run/pixsheaf /tmp/pixsheaf
COPY --from=build /out/pixsheaf-api /out/pixsheaf-worker /usr/local/bin/
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/pixsheaf-api", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
