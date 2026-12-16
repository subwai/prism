# @prism/sync

Node-only shared wire formats, security primitives, transport code and sync rules shared between
Prism Host and the desktop app's main process and host worker.

## Organization

`src/` holds one folder per domain, plus `index.ts` as the package's entry point.

| Folder       | What it is for                                                                       |
| ------------ | ------------------------------------------------------------------------------------ |
| `paths/`     | Cross-platform library-relative path normalization, collisions, and Windows checks.  |
| `protocol/`  | Versioned Host API capabilities, schemas, headers, and compatibility checks.         |
| `auth/`      | Self-signed certificates, pinned public keys, PAKE pairing, windows, revocations.    |
| `transport/` | Transport interfaces and the HTTP/2 mTLS client and server over `node:http2`.        |
| `clock/`     | The hybrid logical clock that orders edits from different devices.                   |
| `notes/`     | The versioned, signed edit-note format: schemas, signing, reading and plan hashes.   |
| `merge/`     | The fixed merge rules: which edit wins, free names, Trash plans, note-to-file match. |
| `client/`    | A device's side of sending notes and uploads to the primary, over a transport.       |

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
- **Hybrid logical clock (HLC):** Each edit is stamped with the wall clock in milliseconds plus a
  small counter. A device's next stamp is never earlier than its last, even when its wall clock
  jumps back, and a device that sees a later stamp from another device moves its clock up to it.
  Equal stamps from two devices are ordered by device ID, so every machine orders every pair of
  edits the same way. A received stamp more than a day ahead of the local clock is refused and
  reported, never thrown, so the app can show it.
- **Notes:** One edit a device made (a rating, a keyword added or removed, a rename, a folder
  rating, a Trash run, or an added file), with a random 128-bit op ID, the device ID, a gap-free
  per-device sequence number, the HLC stamp, and what the device saw: the file's exact path, size,
  modified time, content fingerprint and file ID as a hint. A note travels as its exact JSON text
  plus a signature by the device's paired key, so the signature covers the very bytes signed. A
  reader checks the format version before anything else and stops at one it doesn't know. There is
  no note for deleting for good or emptying the Trash.
- **Scope notes:** A Trash note names its scope (folder, depth, search, filters and the Trash
  dialog's choices) together with the exact entries it planned and a hash of their paths. The
  primary expands the scope again; if the list differs, the note is set aside rather than applied.
- **Merge rules:** Later wins by HLC for ratings, each keyword, renames and folder ratings; Trash
  wins over an edit but the edit is still written, so Put Back restores it; a name already taken
  becomes "name (2)". The rules belong to the note format version, so two builds reading one
  version always merge the same way.
- **Sending notes and their results:** A device sends its notes to the primary in order, and the
  host answers note by note whether it kept each. Later the device asks for its results after the
  last one it has: each names what became of the note (applied, superseded by a later edit, filed,
  or set aside with a reason) and the host catalog's change point that holds it, and the answer
  says why the device's next note waits, if it does. Asking also tells the host it may forget the
  results before. The wire format is in `protocol/notes.ts`; `client/` holds the device's steps,
  which take the device's outbox as an interface, so the host's tests run them against a real
  primary and a real outbox.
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
- **Algorithms apart from formats:** `clock/` and `merge/` are pure functions over plain data that
  read and write nothing. `notes/` holds the wire format and its checks. Storage, the outbox and
  the primary's applier live with their owners and call these functions.
- **Notes and merge rules change together:** changing a note field or a merge rule means a new
  note format version, never an edit to an existing one.
- **Results, not throws:** functions that judge received data (a clock, a note, a file, a plan)
  return a `kind` union the caller can show or act on.
- **Tests:** every folder keeps its unit tests in a sibling `__tests__/` directory.
