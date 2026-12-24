# @prism/host-service

Standalone plain-Node Prism Host server that holds a library's host identity, paired devices,
pairing flow, discovery, standalone catalog, packed thumbnails, resumable snapshots, and versioned
HTTP/2 + mTLS API.

## Organization

`src/` is split by layer and domain, with `src/index.ts` as the CLI and library entry point,
`src/catalog-thread.ts` as the plain-Node worker thread entry for `@prism/catalog`, and
`drizzle.config.ts` configuring SQLite migrations.

| Folder           | What it is for                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database/`      | Opening `host.db` (schema and migrations) and read-only lookups on the library DB.                                                                                                                                                                                                                                                                          |
| `repositories/`  | One-query SQL functions over `host.db` and the library catalog, one file per table.                                                                                                                                                                                                                                                                         |
| `auth/`          | Host identity initialization, PAKE pairing windows, device roles, and revocations.                                                                                                                                                                                                                                                                          |
| `control/`       | Local-only loopback HTTP control server, bearer-token discovery file, bounded live log ring buffer, and NDJSON status/log streaming for desktop apps.                                                                                                                                                                                                       |
| `disk/`          | Safe host-side folder browsing and library root path validation.                                                                                                                                                                                                                                                                                            |
| `discovery/`     | Local-network mDNS announcing and automatic router port mapping (`remote/`).                                                                                                                                                                                                                                                                                |
| `library/`       | The `@prism/library` runtime, photos' details, thumbnails, previews, range originals, and live NDJSON events.                                                                                                                                                                                                                                               |
| `snapshots/`     | Scheduled and on-demand zstd catalog snapshots with resumable HTTP `Range` serving.                                                                                                                                                                                                                                                                         |
| `notes/`         | What a primary host does with devices' notes: `receiving/` checks and keeps them, `applying/` applies each kind, and `uploads/` stages and files adds. The applier and its general mechanisms (each device's run, the owner's confirmation) sit at the top.                                                                                                 |
| `operations/`    | The primary's operation log: turning applied changes into hash-chained entries in the background, keeping each file's hash, and trimming. `outside-changes/` notices what other programs change, and `for-mirrors/` answers mirrors: pages of entries and of library files, files' bytes, and which files are gone.                                         |
| `mirror/`        | What a mirror host does: pairing with the primary, comparing itself with it, following its operation log, copying the files it lacks, and keeping the ones it replaces or deletes. `primary/` finds and pairs with the primary, `changes/` brings the copy in line with it, `files/` copies and keeps files, and `take-over/` makes the mirror the primary. |
| `server/`        | Starting and stopping the host, and what an owner can have it do, over the network or at the host itself.                                                                                                                                                                                                                                                   |
| `server/routes/` | The HTTP/2 + mTLS routes, a file per part of the Host API, with their schemas and the checks they share.                                                                                                                                                                                                                                                    |

## Concepts

- **One-time setup code and owner role:** When a new host starts with no owner yet, it opens a
  single-use pairing window and prints a short setup code. While that window is open it also
  writes the code to `setup-code.json` in its data folder, for the installers' helpers to show:
  the Windows installer's last page and Start menu, and `prism-host setup-code` on a Mac. Docker
  hosts show it in the container's log. A code lasts five minutes, so the helpers restart the host
  for a new one. The first device to complete PAKE
  pairing becomes an _owner_—the only role allowed to pick the library folder, open new pairing
  windows, and rename, change roles of, or revoke other devices—and the setup code stops working
  immediately.
- **Device roles (`owner`, `member`, `viewer`):** Three permission levels stored per paired device.
  An _owner_ manages the host and its devices, a _member_ can browse, upload photos to a primary
  host and (in a later phase) edit them, and a _viewer_ has read-only access. Revoking or demoting the last active owner
  over the network is blocked so a host cannot be locked out by accident; recovering from losing
  every owner device requires a local ownership reset on the host itself: with the host stopped,
  `index.js --reset-ownership` revokes every owner, and the next start shows a new setup code.
- **Pairing again:** a device that forgot the host on its side still has its key, so it can pair
  again with any fresh code. Proving both the code and that key refreshes its name and pairing
  time and keeps the role that key already has, so a viewer code never demotes an owner. A
  different key that claims an active device's ID is refused, so a code can't push a real device
  out. A revoked device that pairs again takes the code's role. The host's log names each device
  it refuses, with the start and end of its key, because two builds of Prism on one computer
  share a name but each has a key of its own.
- **Host private SSD database (`host.db`):** A small SQLite database in WAL (write-ahead log) mode
  kept in the host's own data directory rather than inside the photo library folder. It holds the
  host's TLS identity key, configured library root, and paired devices so none of that is ever
  copied or exposed with the photos.
- **mDNS / DNS-SD (Bonjour) announcing:** Local-network UDP multicast announcements
  (`224.0.0.251:5353`) under `_prism._tcp.local` so Macs on the same home Wi-Fi or Ethernet find a
  Prism Host automatically without typing an IP address. Incoming query responses are throttled to
  at most once per second (RFC 6762 §6) and coalesced so chatty routers cannot trigger a multicast
  storm. On shutdown, the host sends a _goodbye packet_ (TTL 0) so clients remove it from their
  discovery list right away.
- **Local loopback control API and persisted settings:** When enabled (on by default in CLI `serve`,
  disabled with `--no-control` or `PRISM_HOST_CONTROL=0`), the host binds a plain HTTP control
  server strictly to `127.0.0.1` on an ephemeral port and writes the port and a random 256-bit
  bearer token to `control.json` (`0o600`, removed on clean shutdown) in its control directory
  (`--control-dir` / `PRISM_HOST_CONTROL_DIR`, defaulting to the data directory). Splitting the
  control directory lets packaged services grant the signed-in desktop user read-only access to
  `control.json` while keeping `host.db` and `host-settings.json` strictly isolated in the private
  data directory. Local management tools authenticate with that token to read live status, stream
  NDJSON status and log events from a fixed-capacity 500-entry ring buffer, manage pairing windows
  and devices, pick the library folder, make the host the library's primary or a mirror, answer
  for an owner what a mirror or a primary waits for, update `host-settings.json` (which sits below environment
  variables and CLI flags in startup precedence), and request a graceful shutdown.
- **Idle sleep prevention (`keepAwake`):** Prevents the host machine from going to idle sleep
  (while still allowing the display to turn off) via `@prism/fs-native`. In `active` mode (the
  default), the host holds an OS sleep guard only while indexing, making thumbnails, building a
  snapshot, or serving connected clients; `always` holds it for the host's entire lifetime, and
  `off` never acquires one. Mode changes from `PUT /control/settings` apply live and the guard is
  always released on idle or shutdown.
- **Wake-on-LAN (Magic Packet):** The host inspects its active physical IPv4 LAN interfaces
  (skipping virtual adapters and invalid MACs) and reports its primary LAN MAC address in pairing,
  status, and local control responses. Paired Prism desktop apps save that MAC address and can
  broadcast a 102-byte UDP Magic Packet (port 9) over the local network to wake a sleeping wired
  Ethernet host.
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
- **Host folder browser:** An owner-only endpoint that lists the user's home and Pictures folders,
  the disks, and the subfolders of any of them so the desktop app can pick the library folder remotely while rejecting
  relative paths, traversal segments (`..`), and NUL bytes.
- **Read-only volume identity ("missing is not empty"):** Phase 1 never writes anything inside the
  photo library folder. When an owner configures the library root, Prism Host records the disk's
  volume serial/UUID and the root folder's own file ID in `host.db`. If a drive is unmounted or
  replaced with an empty mount-point folder, the host marks the library offline, returns `503` for
  originals, and pauses indexing without deleting any catalog rows.
- **Details pass:** Prism Host runs `@prism/catalog` without a views thread (`views: false`) and
  reads each photo's EXIF details in the background, as sorting and filters need them. That
  takes a small part of each file, where a thumbnail takes the whole of it.
- **Thumbnails on demand:** The host makes a thumbnail the first time a client shows the photo, and
  keeps it in its packed thumbnail store (`thumbnails/`). Video stills come from `ffmpeg` without
  reading the whole video. Thumbnail keys use the same library-relative path formula as desktop
  clients so local 5 GB caches stay identical.
- **Making every thumbnail (`makeAllThumbnails`):** Off by default, as it reads every photo whole.
  Turned on in the desktop app, with `PUT /control/settings` or with
  `PRISM_HOST_MAKE_ALL_THUMBNAILS=1`, the host makes the thumbnails nobody has viewed yet, once
  photos' details are read, after what clients ask for. It goes through the catalog in the order
  entries changed, so it looks at each entry once, and then only at what is new.
- **Clearing the stored thumbnails:** `DELETE /control/thumbnails`, or Clear Thumbnails in the
  desktop app. It starts an empty store, then deletes the old pack files. Clients keep their own
  copies. In Docker, where no desktop app runs, stop the container and delete `thumbnails/` in its
  data folder.
- **Thumbnail streams:** A client asks for the thumbnails on its screen in one request, which it
  drops and replaces as the user scrolls. Stored thumbnails go out first; the rest are made a few
  at a time and go out as each is ready. A thumbnail whose file is already being read is finished
  and stored even if the client dropped the request, because its next request usually wants the
  same one and joins that work. The host says `missing` only for a file it can't make a thumbnail
  of. While the library's disk is offline, the thumbnails wait for it.
- **Scheduled zstd snapshots and resumable catch-up:** Compressed catalog snapshots are built into
  `snapshots/` via `VACUUM INTO` + streaming zstd and refcounted while clients download them with
  HTTP `Range` and `If-Match`. Clients then page through indexed changes up to 4,096 rows at a time
  and listen on `/api/v1/events` for live NDJSON pushes (throttled to at most once per second for
  catalog changes). A host answers with its last snapshot even if its catalog has grown far past it,
  as during the first read of a library; clients read the rest as changes.

- **Uploads, staging and filing:** Only a _primary_ host writes into its library, so only a
  primary takes uploads. A device sends a file it added to the upload path named by the file's
  content hash and size, in as many requests as it takes; the host keeps it in `.prism-uploads`
  at the library's root, working out its hash as the bytes arrive and checking it once the last
  byte is in. When the add's note is applied, the filer checks the library for the same file
  (same size, then the same first and last 64 KB, then the same full hash, kept in `host.db` by
  file ID, size and modified time) and either says where it already is or moves it into its folder
  under a free name. Each move is recorded in `host.db` until the catalog holds its file, so one a
  crash cut short is finished before the next filing. `docs/architecture.md` has the steps, costs and limits.

- **Taking a Mac's catalog:** an owner can hand the host what their Mac already read of the
  library over the share, once, so the host doesn't read every photo again. Any host takes one,
  read-only too, as it writes nothing into the library. `GET /api/v1/hand-over` says how far the
  last one got, and `POST /api/v1/hand-over/pages` keeps the next page: its thumbnails wait in a
  pack of their own under the Mac's keys, and its details in the catalog's staging table. The
  details pass adopts each photo its own walk lists at the same path, size and modified time, and
  moves its thumbnail into the library's pack under the key it has here. Thumbnails of files it
  drops unadopted are deleted, and the waiting pack goes once nothing waits. `docs/architecture.md` has the steps and costs.

- **Becoming the primary:** a host starts out read-only, writing nothing into its library. An
  owner makes it the library's primary from the app, once (`POST /api/v1/library/primary`),
  which is refused once it is already a primary or a mirror. The request carries the first
  primary record, number 1, signed by that owner's device and naming this host's key; the host
  keeps it as the start of its operation log. Someone at the host can do the same in the desktop app
  (`POST /control/library/primary`), without an owner's device, and the host then signs the record
  with its own key. The host then opens its library again as a
  primary's, with notes, uploads and the operation log, which `library/` groups as the primary's
  parts.

- **Moving the primary:** an owner moves the role to a mirror with a signed record that names it
  (`POST /api/v1/library/primary/move`). The primary answers 409 while the mirror would lack a
  change; otherwise it is read-only from then on, and still gives its log out. The mirror finds the
  record on its next check, becomes the primary, and opens its library again as one.
  `docs/architecture.md` has the steps.

- **Notes on a primary:** A device's edits arrive as signed notes, which only a primary takes, and
  only from an owner's or member's device. Each is committed to `host.db` before the device hears
  it was kept, and applied in its device's unbroken run, one note at a time, through the safe
  writer. A note waits while it moves or renames more than 500 items until an owner confirms it, or
  while its clock is more than a day ahead. What is kept of applied notes is the merge rules' clocks
  and file states, and each result until its device has it. The files a note changed go to the
  operation log. `docs/architecture.md` has the steps, costs and limits.

- **Operation log on a primary:** every change the primary makes to its files, a file added,
  rewritten, moved or sent to the Trash, is logged in `host.db` for mirrors to pull and replay.
  The note applier only records the change as waiting (with the exact byte ranges written when
  Prism edited the file), in the transaction that ends the note's turn, so logging never slows it;
  a background logger then hashes the files or changed 4 MiB blocks it needs, builds exact or
  block-diff patches, and appends the entry, chained to the one before. Each file's hash and block
  table are kept by path, size and modified time, so a file is read whole at most once while it
  stays the same. Those reads and mirror byte streams (`POST /api/v1/operations/bytes`, in 8 MiB
  chunks, throttled to 20 MB/s while live clients read the disks) are background jobs of the
  library's scheduler. Changes made on disk outside Prism are detected from the folder watcher,
  coalesced through a 10 s quiet-time buffer (so growing file copies and transient temp files
  settle before hashing), and logged with `source: 'outside'`. Entries are kept while a mirror
  still needs them, but never past 90 days or 1 GB. `docs/architecture.md` has the steps, costs
  and limits.

- **Becoming a mirror:** an owner makes a read-only host a mirror, once
  (`POST /api/v1/library/mirror`). The request holds a code from the primary's pairing window, the
  primary's key and the addresses it may answer at, and where to make the folder for the copy, or
  that the folder given is itself a copy, which an owner confirmed the mirror may change. The
  host pairs with the primary as a viewer, at the first address that answers, and keeps that
  address. `GET` on the same path says how many files are still missing and what stopped the mirror,
  if anything did, `POST /api/v1/library/mirror/approval` lets it apply a mass change, and
  `PUT /api/v1/library/mirror/primary-address` gives it the primary's new addresses. Someone at the
  host can do all of these with the control API (`/control/library/mirror` and the same paths below
  it). They give the primary's address without its key, which the pairing code then vouches for.
  After the primary moved, `POST /api/v1/library/mirror/primary` has another mirror, or the old
  primary, follow the new one; only an owner's Prism can ask for that.

- **Replacing a primary that is gone:** a mirror that can't reach its primary becomes the primary
  when an owner sends it a signed record that says so (`POST /api/v1/library/primary`, as for a
  library's first primary). It then keeps sending the owners' records to the old primary
  (`POST /api/v1/operations/primary-records`), which stops writing once it is back and reads them.
  It finds an old primary that is back at another address by listening for its announcements.

- **A mirror's folder:** a mirror replaces and deletes files in its copy of the library, so it only
  takes an empty folder on the host's own disks, never one that already holds photos, except the old
  primary's own library once an owner has confirmed it. It puts a `.prism-mirror` folder inside,
  which every Prism connection ignores: `mirror.json` says which mirror and library the copy belongs
  to, `incoming/` holds the file being downloaded, and `kept/` the files it replaced or deleted, by
  the day. `docs/architecture.md` has the steps.

- **Packaged host:** every package runs the same staged folder with plain Node: the built
  `index.js` and its catalog thread, the packages the build leaves out (Sharp, ExifTool and the
  native addons), and the license. `pnpm deploy` copies those packages from the lockfile, for the
  system it runs on, so each installer is built on its own system. The Windows installer runs the
  host as a service under the LocalService account alongside the Prism Host desktop app
  (auto-started on desktop sign-in), keeping `host.db` and `host-settings.json` in
  `%ProgramData%\Prism Host\data` (readable only by LocalService, SYSTEM and Administrators) while
  placing `control.json` in `%ProgramData%\Prism Host\control` with read-only access for locally
  signed-in desktop users (`INTERACTIVE`). The Mac installer runs the host as a launchd agent for
  the user who installed it, installs `Prism Host.app` into `/Applications` for menu-bar access,
  and keeps data in `~/Library/Application Support/Prism Host`. The Docker image keeps data in
  `/data` and reads the library from `/library`. Installers and images are unsigned, as Prism's
  test builds are.

## Rules

- **Plain Node only:** never import `electron`, `@prism/main`, or `@prism/renderer`. The build
  bundles `src/index.ts` and `src/catalog-thread.ts` into `out/host-service/` as plain Node ESM with native
  addons external.
- **Database layers:** only `database/` opens SQLite connections (through `@prism/shared/sqlite` in
  WAL mode). All SQL lives in `repositories/`, one file per table and one query per function; auth
  and server modules hold no SQL.
- **Migrations:** change tables by editing `database/schema.ts`, or `database/mirror-schema.ts` for
  a mirror's, and running
  `pnpm turbo db:generate -F @prism/host-service`. Never edit a migration that has shipped.
- **Security invariants:** never skip pairing windows or mTLS checks based on local/private IP
  addresses, never trust unpinned certificates outside an open pairing window, never open an outside
  router port before at least one owner is paired, and enforce owner permissions and last-owner
  protection on device management.
- **Dependencies:** `dependencies` lists exactly what the built host loads at run time, the
  packages the build leaves out, since the packaging ships those and nothing else. Everything
  the build bundles is a dev dependency.
- **Bundled programs:** a program an installer bundles is downloaded from its own project's
  releases and pinned by SHA-256, never fetched by a moving name such as `latest`.
- **Tests:** every folder keeps unit tests in a sibling `__tests__/` directory, using temp
  directories, `announce: false`, and `remoteAccess: false` by default (or injected mock UDP/HTTP
  transports) so tests never touch user libraries, multicast sockets, or real routers.
