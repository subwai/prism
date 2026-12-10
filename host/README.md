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
| `discovery/`    | Local-network mDNS announcing and automatic router port mapping (`remote/`).        |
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
- **UPnP, NAT-PMP, and PCP (automatic router port forwarding):** Three standard ways a program asks
  a home router to forward one incoming port from the internet to the host and report the home's
  current public IPv4 address. Prism Host tries **PCP** (Port Control Protocol, UDP port 5351), then
  **NAT-PMP** (its older sibling on the same port), and finally **UPnP IGD** (Internet Gateway
  Device discovery over multicast plus XML/SOAP) as a fallback. It renews the lease before it
  expires and removes the mapping on shutdown or ownership reset. A host never opens an outside
  router port until at least one _owner_ is paired.
- **CGNAT (Carrier-Grade NAT):** When an internet provider shares one public IPv4 address across many
  households and gives the home router an internal ISP address (usually in `100.64.0.0/10`) or a
  private address behind a second router. Incoming IPv4 connections cannot reach a home behind
  CGNAT directly, so Prism Host detects these non-public addresses and refuses to advertise them as
  a reachable public IPv4 address.
- **IPv6 global vs. link-local addresses:** Every modern machine has a _link-local_ IPv6 address
  (`fe80::...`) that works only on the local Wi-Fi or Ethernet, and sometimes a private _unique
  local_ address (`fc00::` / `fd00::`) that works only inside the home network. By contrast, a
  _global unicast_ IPv6 address (`2000::/3`) is directly reachable across the internet without port
  forwarding. When the host has a global IPv6 address—even if IPv4 is behind CGNAT or the router
  disallows UPnP—it advertises that global address so paired clients can connect from away.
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
  addresses, never trust unpinned certificates outside an open pairing window, never open an outside
  router port before at least one owner is paired, and enforce owner permissions and last-owner
  protection on device management.
- **Tests:** every folder keeps unit tests in a sibling `__tests__/` directory, using temp
  directories, `announce: false`, and `remoteAccess: false` by default (or injected mock UDP/HTTP
  transports) so tests never touch user libraries, multicast sockets, or real routers.
