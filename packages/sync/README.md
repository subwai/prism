# @prism/sync

Node-only shared wire formats, security primitives, transport code and sync rules shared between
Prism Host and the desktop app's main process and host worker.

## Organization

`src/` holds one folder per domain, plus `index.ts` as the package's entry point.

| Folder        | What it is for                                                                         |
| ------------- | -------------------------------------------------------------------------------------- |
| `paths/`      | Cross-platform library-relative path normalization, collisions, and Windows checks.    |
| `protocol/`   | The Host API's paths, schemas, headers and compatibility checks, for both ends to use. |
| `auth/`       | Self-signed certificates, pinned public keys, PAKE pairing, windows, revocations.      |
| `discovery/`  | Finding the hosts that announce themselves on the local network, over mDNS.            |
| `transport/`  | Transport interfaces and the HTTP/2 mTLS client and server over `node:http2`.          |
| `clock/`      | The hybrid logical clock that orders edits from different devices.                     |
| `notes/`      | The versioned, signed edit-note format: schemas, signing, reading and plan hashes.     |
| `merge/`      | The fixed merge rules: which edit wins, free names, Trash plans, note-to-file match.   |
| `client/`     | A device's side of pairing with a host, and of sending notes and uploads to it.        |
| `operations/` | The operation log's versioned, hash-chained entry format, for mirrors to pull.         |
| `blocks/`     | 4 MiB block-hash tables, their binary form, and the file patch format.                 |
| `primary/`    | Signed primary-number records: which host is the primary, and how to order them.       |
| `mirroring/`  | The rules a mirror runs on pulled entries: their order, and the mass-change pause.     |

## Concepts

- **Catalog hand-over:** The Host API's pages that give a host what a Mac's catalog of the same
  library read over the share: each photo's details, in a named format (`DETAILS_FORMAT_VERSION`),
  with its path, size and modified time, and the thumbnail the Mac kept. A receiver keeps only
  formats it reads, and matches files by path, size and modified time within the tolerance
  `isSameFileState` uses, never by file ID.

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
  wins over an edit, but a rating or keyword is still written into the file there, so Put Back
  restores it, while a rename or folder rating is set aside; a name already taken becomes "name
  (2)". The rules belong to the note format version, so two builds reading one version always merge
  the same way.
- **Sending notes and their results:** A device sends its notes to the primary in order, and the
  host answers note by note whether it kept each. Later the device asks for its results after the
  last one it has: each names what became of the note (applied, superseded by a later edit, filed,
  or set aside with a reason) and the host catalog's change point that holds it, and the answer
  says why the device's next note waits, if it does. Asking also tells the host it may forget the
  results before. The wire format is in `protocol/notes.ts`; `client/` holds the device's steps,
  which take the device's outbox as an interface, so the host's tests run them against a real
  primary and a real outbox.
- **Operation log:** The primary's ordered record of every change it made to its library's files:
  a file added, changed, moved, deleted for good, sent to Prism's Trash or put back, and empty
  folders added. A folder's move, delete, Trash or Put Back is one entry that says how many files
  it covered. Entries are numbered 1, 2, 3… with no gaps, and each names the hash of the one
  before it (_hash-chained_), so a mirror applying them in order notices a missing, changed or
  foreign entry before it touches a file. Each entry also carries the primary number of the host
  that wrote it, the log's _epoch_, and whether Prism made the change or the primary's watcher
  found it. Like a note, an entry travels and is stored as its exact JSON text, and its hash is
  taken over that text. A file an entry adds or changes always comes with its content hash; one
  it moves, trashes or deletes may have none, when the primary never read it whole, such as a
  file that was in the library before the log began, and a mirror then knows it by its size and
  modified time.
- **Epochs:** A clean handover to a mirror that has pulled everything carries the log on
  unbroken. When the primary is dead and an owner promotes a mirror anyway, the promoted mirror
  may lack the last entries, so the log goes on from where it was in the next epoch. The signed
  primary record that starts the epoch names that point (`continuesAfter`), and a mirror judges a
  later epoch's entries by it, not by their own numbers: one that had got further sees the epoch
  start before its last entry and stops with the entries the new primary never had, for an owner
  to settle.
- **Block hashes and content hashes:** Files over 16 MiB keep a table of the SHA-256 of each
  4 MiB block, stored in a compact binary form (14 bytes plus 32 per block). Comparing a file's
  table from before and after an outside change shows which blocks to send. A file's content hash
  in the log, `sha256-4mib-blocks:<hex>`, is the SHA-256 of its block hashes, so after an
  in-place edit of a large video it is worked out again from the blocks touched, not by reading
  the whole file. The block size is part of the algorithm's name, as every hash names its
  algorithm.
- **File patches:** A change entry may carry a patch: the byte ranges to write, each at most one
  block long with the SHA-256 of its new bytes, and the file's size before and after. Prism's own
  edits list the exact bytes they wrote; an outside change lists the changed blocks; a file with
  more than 4,096 changed blocks, or under 16 MiB and changed outside Prism, is pulled whole. The
  new bytes follow the entry as one stream, range after range, so a mirror holds at most one range
  in memory and checks its hash before writing it.
- **Primary-number records:** A record says which host, by its key's fingerprint, is the
  library's primary, with a number that goes up by one at each change and the hash of the record
  before. An owner's device signs it, so any host can pass it on. Only the first record can be
  signed by the host it names instead, for when someone at that host makes it the primary. Next to the newest record a host
  knows, a received one is newer, the same, older, or in conflict (two records with one number, a
  next record that doesn't name the known one, or an epoch that doesn't fit a handover or an
  emergency promotion). A conflict is never settled automatically.
- **Mass-change pause:** A mirror stops before an entry that would take it past 500 files deleted
  for good, or 500 files rewritten outside Prism, within a day of the primary's log times, counted
  since an owner's last go-ahead. Moves, Trash, Put Back, adds and Prism's own edits never count,
  since they lose nothing on a mirror. Emptying more than 500 items from the Trash, which an owner
  already confirms on the primary, so pauses every mirror for a second go-ahead. A mirror's
  comparison with the primary pauses at the same number, counting all the files it found.
- **HTTP/2 multiplexing and range requests:** _HTTP/2_ carries many thumbnail and API requests at
  once over one encrypted connection. _Range requests_ fetch a specific byte slice of a file so
  videos can scrub and large snapshot downloads can resume.

## Rules

- **Node-only:** this package imports Node built-ins (`node:crypto`, `node:http2`, `node:tls`,
  `node:stream`) and must never be imported by `apps/prism/renderer` or browser bundles. UI-facing
  host and pairing types belong in `@prism/shared`.
- **Dependencies:** `@prism/sync` may depend only on `@prism/shared` and catalog packages. It never
  imports Electron, `@prism/catalog`, `@prism/media`, `@prism/library`, or `@prism/host-service`.
- **Stream large payloads:** binary transfers (snapshots, originals, thumbnails) must stay
  streamed with bounded memory and never buffer whole files in memory.
- **No guessing on versions:** protocol mismatches must explicitly report whether the client or the
  host needs an update.
- **Algorithms apart from formats:** `clock/`, `merge/` and `mirroring/` are pure functions over
  plain data that read and write nothing. `notes/`, `operations/`, `blocks/` and `primary/` hold
  formats and their checks. Storage, the outbox, the primary's applier, the operation log's store
  and the mirror's puller live with their owners and call these functions.
- **Strict formats:** every format names its version, and a reader checks the version before
  anything else, stopping at one it doesn't know rather than skipping it or reading part of it.
  Objects are strict, so an unknown field is refused, not ignored.
- **Notes and merge rules change together:** changing a note field or a merge rule means a new
  note format version, never an edit to an existing one. Likewise, an operation entry and the file
  patch inside it share the operation format's version.
- **Results, not throws:** functions that judge received data (a clock, a note, a file, a plan)
  return a `kind` union the caller can show or act on.
- **Tests:** every folder keeps its unit tests in a sibling `__tests__/` directory.
