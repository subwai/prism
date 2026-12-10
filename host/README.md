# @prism/host

Standalone plain-Node Prism Host server that holds a library's host identity, paired devices,
pairing flow, discovery, and versioned HTTP/2 + mTLS API.

## Organization

`src/` is split by layer and domain, with `src/index.ts` as the CLI and library entry point and
`drizzle.config.ts` configuring SQLite migrations.

| Folder          | What it is for                                                                      |
| --------------- | ----------------------------------------------------------------------------------- |
| `database/`     | Opening the host's private SSD SQLite database, its schema, and bundled migrations. |
| `repositories/` | One-query SQL functions over the host database, one file per table.                 |
| `auth/`         | Host identity initialization, PAKE pairing windows, device roles, and revocations.  |
| `disk/`         | Safe host-side folder browsing and library root path validation.                    |
| `discovery/`    | Optional local-network mDNS (DNS-SD) announcing over UDP multicast.                 |
| `server/`       | HTTP/2 + mTLS request routing, API schemas, and server startup/shutdown lifecycle.  |

## Concepts

- **One-time setup code and owner role:** When a new host starts with no owner yet, it opens a
  single-use pairing window and prints a short setup code. The first device to complete PAKE
  pairing becomes an _owner_—the only role allowed to pick the library folder, open new pairing
  windows, and rename, change roles of, or revoke other devices—and the setup code stops working
  immediately.
- **Device roles (`owner`, `member`, `viewer`):** Three permission levels stored per paired device.
  An _owner_ manages the host and its devices, a _member_ can browse and (in later phases) edit or
  upload photos, and a _viewer_ has read-only access. Revoking or demoting the last active owner
  over the network is blocked so a host cannot be locked out by accident; recovering from losing
  every owner device requires a local ownership reset on the host itself.
- **Host private SSD database (`host.db`):** A small SQLite database in WAL (write-ahead log) mode
  kept in the host's own data directory rather than inside the photo library folder. It holds the
  host's TLS identity key, configured library root, and paired devices so none of that is ever
  copied or exposed with the photos.
- **mDNS / DNS-SD (Bonjour) announcing:** Local-network UDP multicast announcements
  (`224.0.0.251:5353`) under `_prism._tcp.local` so Macs on the same home Wi-Fi or Ethernet find a
  Prism Host automatically without typing an IP address. On shutdown, the host sends a _goodbye
  packet_ (TTL 0) so clients remove it from their discovery list right away.
- **Host folder browser:** An owner-only endpoint that lists drives or mount roots and subfolders
  on the host's own disks so the desktop app can pick the library folder remotely while rejecting
  relative paths, traversal segments (`..`), and NUL bytes.

## Rules

- **Plain Node only:** never import `electron`, `@prism/main`, or `@prism/renderer`. The build
  bundles `src/index.ts` into `out/host/index.js` as plain Node ESM with native addons external.
- **Database layers:** only `database/` opens SQLite connections (through `@prism/shared/sqlite` in
  WAL mode). All SQL lives in `repositories/`, one file per table and one query per function; auth
  and server modules hold no SQL.
- **Migrations:** change tables by editing `database/schema.ts` and running
  `pnpm turbo db:generate -F @prism/host`. Never edit a migration that has shipped.
- **Security invariants:** never skip pairing windows or mTLS checks based on local/private IP
  addresses, never trust unpinned certificates outside an open pairing window, and enforce owner
  permissions and last-owner protection on device management.
- **Tests:** every folder keeps unit tests in a sibling `__tests__/` directory, using temp
  directories and `announce: false` so tests never touch user libraries or multicast sockets.
