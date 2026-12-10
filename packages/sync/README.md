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

## Concepts

- **Pinned public keys, SPKI fingerprint, and mTLS:** Instead of accounts, passwords or certificate
  authorities, each paired device saves the SHA-256 fingerprint of the other device's public key
  (its _SPKI_, or Subject Public Key Info). On every connection, _mutual TLS (mTLS)_ proves both
  sides hold their private keys, and Prism checks those saved fingerprints directly while ignoring
  certificate expiry dates so a device is never locked out when a self-signed certificate expires.
- **PAKE (Password-Authenticated Key Exchange — CPace / X25519 / Elligator 2):** The handshake used
  to pair two devices with a short 8-character code. Both sides mix the code with the host's and
  client's public-key fingerprints to derive a shared secret, so someone listening on Wi-Fi or
  running a fake host on the network cannot guess the code offline or relay it to the real host.
- **Pairing window:** Setup and pairing codes only work while an owner has explicitly opened a
  short window (a few minutes, locked out after a few wrong tries) and stop working as soon as one
  device pairs.
- **Unicode normalization (NFC) and case folding:** Different operating systems store accented
  characters and uppercase/lowercase names differently. Prism normalizes relative paths to one
  Unicode form (_NFC_) and a lowercase _match key_ to spot colliding names across platforms while
  keeping each file's exact original bytes for disk operations.
- **HTTP/2 multiplexing and range requests:** _HTTP/2_ carries many thumbnail and API requests at
  once over one encrypted connection. _Range requests_ fetch a specific byte slice of a file so
  videos can scrub and large snapshot downloads can resume.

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
