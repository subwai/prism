# syntax=docker/dockerfile:1

# Prism Host for Linux machines, NASes and cloud servers. Build it from the repository's root:
#   docker build --file host/packaging/docker/Dockerfile .
# The Node.js version matches `NODE_VERSION` in `host/packaging/pinned-downloads.ts`, and pnpm's
# matches the root `package.json`, which a packaging test checks.

# Only its Rust toolchain is used, to build Prism's native addons.
FROM rust:1.99.1-slim-trixie AS rust

# Builds the host and stages it with the packages it loads at run time.
FROM node:24.22.1-trixie-slim AS build
RUN apt-get update \
  && apt-get install --yes --no-install-recommends build-essential ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# In rustup's default folders under the home folder: Turborepo passes a task only the variables
# it is told about, so the addons' builds wouldn't see RUSTUP_HOME or CARGO_HOME, only HOME.
COPY --from=rust /usr/local/cargo /root/.cargo
COPY --from=rust /usr/local/rustup /root/.rustup
ENV PATH=/root/.cargo/bin:$PATH
# The image has no Git, so the Git hooks aren't installed.
ENV LEFTHOOK=0
RUN npm install --global pnpm@12.15.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm turbo stage -F @prism/host -- /stage

# What runs: Node.js, the staged host, and the programs it calls. Sharp brings its own libvips.
FROM node:24.22.1-trixie-slim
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
