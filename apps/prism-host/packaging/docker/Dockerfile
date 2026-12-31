# syntax=docker/dockerfile:1

# Prism Host for Linux machines, NASes and cloud servers. Build it from the repository's root:
#   docker build --file apps/prism-host/packaging/docker/Dockerfile .
# The Node.js version matches `NODE_VERSION` in `apps/prism-host/packaging/pinned-downloads.ts`, and pnpm's
# matches the root `package.json`, which a packaging test checks.

# Only its Rust toolchain is used, to build Prism's native addons.
FROM rust:1.99.1-slim-trixie AS rust

FROM node:24.24.0-trixie-slim AS base

# Prunes the monorepo to `@prism/host-service` and its workspace dependencies so unrelated changes
# (including the Electron desktop app) do not invalidate the dependency install layer.
FROM base AS prune
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY pnpm-workspace.yaml ./
RUN set -eu; \
  version="$(awk '/^[[:space:]]*turbo:/ { print $2; exit }' pnpm-workspace.yaml)"; \
  case "$(uname -m)" in \
    x86_64) target=x86_64-unknown-linux-musl ;; \
    aarch64) target=aarch64-unknown-linux-musl ;; \
    *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;; \
  esac; \
  archive="turbo-${version}-${target}.tar.gz"; \
  release="https://github.com/vercel/turborepo/releases/download/v${version}"; \
  cd /tmp; \
  curl -fsSL "$release/SHA256SUMS" -o SHA256SUMS; \
  curl -fsSL "$release/$archive" -o "$archive"; \
  awk -v name="$archive" '$2 == name && NF == 2 { print }' SHA256SUMS > turbo-checksum; \
  [ "$(wc -l < turbo-checksum)" -eq 1 ]; \
  sha256sum -c turbo-checksum; \
  tar -xzf "$archive" -C /usr/local/bin turbo; \
  chmod 755 /usr/local/bin/turbo; \
  rm -f SHA256SUMS turbo-checksum "$archive"
COPY . .
RUN turbo --skip-infer --no-update-notifier prune @prism/host-service --docker

# Builds the host and stages it with the packages it loads at run time.
FROM base AS build
RUN apt-get update \
  && apt-get install --yes --no-install-recommends build-essential ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
# The addons' build tasks pass these through, in their `turbo.jsonc`.
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup PATH=/usr/local/cargo/bin:$PATH
# The image has no Git, so the Git hooks aren't installed.
ENV LEFTHOOK=0
RUN npm install --global pnpm@12.30.0
WORKDIR /repo
# Install dependencies first from the pruned manifests so source edits reuse this layer.
# `--config.enable-global-virtual-store=false` keeps the virtual store inside `node_modules/.pnpm`
# so a cached layer stays self-contained when restored without the BuildKit store mount.
# `--no-runtime` skips downloading Node.js a second time inside this Node image, and
# `--cpu current` skips other architectures' optional bindings.
COPY --from=prune /repo/out/json/ ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm --config.enable-global-virtual-store=false install --frozen-lockfile --no-runtime --cpu current
COPY --from=prune /repo/out/full/ ./
COPY --from=prune /repo/LICENSE ./
# The native addons' shared Cargo workspace, which Turborepo doesn't know to keep.
COPY --from=prune /repo/Cargo.toml /repo/Cargo.lock ./
COPY --from=prune /repo/scripts/build-rust-addon.ts ./scripts/build-rust-addon.ts
COPY --from=prune /repo/apps/prism-host/packaging/stage-host.ts ./apps/prism-host/packaging/stage-host.ts
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
  --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
  --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
  --mount=type=cache,id=cargo-target,target=/repo/target \
  pnpm turbo build -F @prism/host-service && node apps/prism-host/packaging/stage-host.ts /stage

# What runs: Node.js, the staged host, and the programs it calls. Sharp brings its own libvips.
FROM node:24.24.0-trixie-slim
# ffmpeg makes video stills, Perl runs ExifTool, and libheif with its libde265 plugin decodes
# HEVC photos (HEIC). `heif-dec` comes with `libheif-examples`.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends \
    ffmpeg \
    libheif-examples \
    libheif-plugin-libde265 \
    perl \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /stage /app
# The host's catalog, thumbnails and keys live in /data, which should be on an SSD. The library
# is mounted at /library, read-only, and the owner picks it in the desktop app.
ENV PRISM_HOST_DATA_DIR=/data PRISM_HOST_BROWSE_ROOTS=/library
RUN mkdir /data /library && chown node:node /data
VOLUME /data
# The base image's unprivileged user, so the host never runs as root.
USER node
EXPOSE 8443
LABEL org.opencontainers.image.title="Prism Host" \
  org.opencontainers.image.source="https://github.com/subwai/prism" \
  org.opencontainers.image.licenses="GPL-3.0-only"
# Starts the host once, so an image that builds also runs, on every platform it's built for.
RUN node /app/index.js --version
ENTRYPOINT ["node", "/app/index.js"]
