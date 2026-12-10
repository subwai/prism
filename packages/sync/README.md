# @prism/sync

Node-only shared wire formats, security primitives, and transport code shared between Prism Host
and the desktop app's main process and host worker.

## Organization

`src/` holds one folder per domain, plus `index.ts` as the package's entry point.

| Folder       | What it is for                                                                      |
| ------------ | ----------------------------------------------------------------------------------- |
| `paths/`     | Cross-platform library-relative path normalization, collisions, and Windows checks. |
| `protocol/`  | Versioned Host API capabilities, schemas, headers, and compatibility checks.        |
| `auth/`      | Self-signed certificates, pinned public keys, PAKE pairing, windows, revocations.   |
| `transport/` | Transport interfaces and the HTTP/2 mTLS client and server over `node:http2`.       |

## Rules

- **Node-only:** this package imports Node built-ins (`node:crypto`, `node:http2`, `node:tls`,
  `node:stream`) and must never be imported by `processes/renderer` or browser bundles. UI-facing
  host and pairing types belong in `@prism/shared`.
- **Dependencies:** `@prism/sync` may depend only on `@prism/shared` and catalog packages. It never
  imports Electron, `@prism/catalog`, `@prism/media`, `@prism/library`, or `@prism/host`.
- **Stream large payloads:** binary transfers (snapshots, originals, thumbnails) must stay
  streamed with bounded memory and never buffer whole files in memory.
- **No guessing on versions:** protocol mismatches must explicitly report whether the client or the
  host needs an update.
- **Tests:** every folder keeps its unit tests in a sibling `__tests__/` directory.
