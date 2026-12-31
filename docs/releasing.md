# Releasing

[← Back to the README](../README.md) · [Development](development.md) · [Architecture](architecture.md) · [Concepts](concepts.md)

- [Checks](#checks)
- [Making a release](#making-a-release)
- [Prism Host packages](#prism-host-packages)
- [Release app setup](#release-app-setup)
- [Automatic updates](#automatic-updates)
- [Self-signed macOS test builds](#self-signed-macos-test-builds)
- [Windows signing](#windows-signing)

## Checks

The Checks workflow runs lint, type checking, tests, formatting and package boundaries on pull
requests targeting `main`. A planning job runs the standalone `turbo` binary's `query affected`
without installing dependencies, skipping unaffected jobs and conditional system tools (libheif,
NSIS) before runners spend time setting them up. Node unit checks and Chromium component tests run
in parallel behind the required `checks` status gate. The end-to-end tests run in a job beside the
rest, under Xvfb so they have a display. The Windows job builds and tests the native addons,
shared and library packages, runs Prism Host's packaging tests, and compiles the Windows
installer without LZMA compression to verify the script without installing it. A separate job
checks the Dockerfile and Compose configuration and builds the host's x64 Docker image without
pushing it when Docker files, host staging, or dependency manifests change, reusing BuildKit
layers cached on releases. These checks are separate from release builds.

A lightweight Warm Cache workflow runs on pushes to `main` to keep GitHub Actions caches fresh
between releases: prebuilt Turbo outputs (native addons compiled on Ubuntu 24.04 for glibc
compatibility across Linux runners, Vite bundles, and route types), Cargo dependencies (restored
on PRs only when a Rust addon's build is affected), a Linux SquashFS pnpm store image mounted
through OverlayFS, and the Windows pnpm store. Pull request
jobs restore those caches without writing per-PR copies.

On a pull request, each job runs only the tasks its changes affect, with Turborepo's
`--affected`, which compares the branch with `main` (Markdown-only changes are excluded from build,
check, lint and test inputs). A change to a package runs its own tasks and those of the packages
that depend on it, and a change to the lockfile, a root `package.json`, `turbo.jsonc`, or the
Checks workflow itself runs them all. Formatting, Knip and boundaries read the whole repository, so
they always run, and running the workflow by hand runs everything. The root package lists no
workspace packages other than the native addons it ships and `@prism/brand`, whose icons it
packages, since Turborepo counts a change to any of the root's dependencies as a change to every
package. Its tasks name the process builds they need in `turbo.jsonc` instead.

## Making a release

The release workflow builds macOS (arm64 and x64), Windows (x64 NSIS), and Linux (x64 AppImage)
on native GitHub runners. Two small local actions read the version's release notes and trust the
macOS test certificate. Changesets manages the release PR, and electron-builder uploads the
installers to a draft release that the workflow publishes once every platform is in.

1. Run `pnpm changeset`, select `prism`, and describe the change. Add one to every PR that
   changes what people notice, refactors included when they fix a bug or speed something up;
   without a changeset, merging opens no release PR. Internal process and shared packages stay
   private and do not get separate releases.
2. Merge changes into `main`. Nothing is built for them yet.
3. Changesets maintains a **Release app version** PR containing the final version, changelog,
   consumed changesets, and regenerated lockfile.
4. Merge that PR to build and release its version, such as `0.2.0`.

The workflow builds only when `package.json` holds a version with no published release, so a
rerun of a failed release picks up its draft again and other pushes stop after updating the
release PR. After all platform builds succeed, it uploads installers, blockmaps, and `latest*.yml`
metadata to a draft GitHub release in this repository, then publishes it. Builds never publish
npm packages. Each release's notes are its changelog section, with the pull request and author
that `@changesets/changelog-github` looks up for every changeset, set in small type after the
summary: `- Summary <sub>by @author in #123</sub>`. The version action renames the changelog's
headings for people using the app and gives each an icon: ✨ New, 🔧 Improvements and fixes
and 💎 Major changes.

## Prism Host packages

Prism Host ships on the app's version, in the same release. Beside the app's builds, the release
workflow builds:

- the **Docker image**, built natively on x64 and Arm (`ubuntu-24.04-arm`) runners using
  `turbo prune` and combined into one multi-arch manifest on GitHub's container registry as
  `ghcr.io/subwai/prism-host:<version>`. It gets no `latest` tag: hosts update in a set order, so
  each one names its exact version. The first push makes a private package, which has to be made
  public once in the package's settings;
- the **Windows installer**, `prism-host-<version>-win-x64.exe`, built with NSIS on Windows,
  bundling the plain-Node Windows service alongside the Electron desktop app, together with
  `prism-host.yml` update metadata;
- the **Mac disk image**, `prism-host-<version>-mac-universal.dmg`, one universal app for both
  kinds of Mac, built with `electron-builder` on a Mac, containing `Prism Host.app` (which bundles
  the plain-Node host service, universal `node`, and universal `ffmpeg` inside
  `Contents/Resources/host/` so dragging to Applications installs everything and Squirrel.Mac
  updates both atomically), together with `prism-host-<version>-mac-universal.zip` and
  `prism-host-mac.yml` update metadata.

Both installers and their update files are added to the draft, and the workflow publishes only
once they and the app's update metadata are there. On macOS, `Prism Host.app` is signed with the
same self-signed test certificate as Prism so Squirrel.Mac can verify updates; Windows installers
remain unsigned unless Windows signing secrets are supplied. Run by hand from another branch, the
workflow builds them all and uploads or pushes nothing.

## Release app setup

The release PR is opened by a GitHub App rather than `GITHUB_TOKEN`, because GitHub doesn't
start workflows for pull requests made with `GITHUB_TOKEN`, so the Checks would wait for
approval. To set it up once:

1. Create a private GitHub App under your account's **Developer settings**, with no webhook and
   the repository permissions **Contents: Read and write** and **Pull requests: Read and
   write**.
2. Install the app on this repository only.
3. Add its client ID as the repository variable `RELEASE_APP_CLIENT_ID`, and a private key
   generated on the app's page as the repository secret `RELEASE_APP_PRIVATE_KEY`.

## Automatic updates

Packaged applications check for updates on startup, download them in the background, and install
downloaded updates on normal quit. **Check for Updates** (in the app menu on macOS, File
elsewhere) checks again, and the window says what it found in a toast that goes after a few
seconds; the item shows a download in progress and becomes **Restart to Update** once one is
ready. The window then shows a toast with **Restart**, which stays until the user restarts or
chooses **Later** (which hides it for that launch). The main process tells the window when an
update is ready, and a window opened afterwards asks, so it shows the toast too. Restarting
reopens the window on the page it showed, which the saved window state keeps for that launch
only. Development and `pnpm start` skip update checks.

`electron-builder.yml` defines the app identity, installers, and update provider. Keep the app
ID and signing identity consistent across versions.

Prism Host's desktop app updates itself the same way, on its own `prism-host` channel
(`prism-host.yml` on Windows and `prism-host-mac.yml` on macOS) so its metadata never collides
with Prism's `latest*.yml` in the same GitHub release. Because Prism Host stays open in the menu
bar or system tray, it checks on startup and every six hours while idle, offers **Check for
Updates** and **Restart to Update** in the status icon menu (and the macOS app menu when its
window is focused), and shows the same restart toast in its window. On macOS, the app spawns and
stops its bundled host directly, so restarting into an update restarts both halves on the new
version; on Windows, **Restart to Update** runs the NSIS installer silently with UAC
elevation (`elevate.exe`) and `--force-run` so both the service and tray app update and reopen.
Once an update is ready, Prism Host also restarts automatically after one minute with no connected
clients (and no active pairing window or snapshot build), unless the user chose **Later** for that
launch; on Windows, unattended auto-restart runs only when the app is already elevated so it never
exits into an unanswered UAC prompt.

The repository is public, so installed apps read its releases without a token. Never embed the
CI publishing token in the app.

## Self-signed macOS test builds

Notarization is disabled. The workflow uses a persistent self-signed code-signing identity,
which must be trusted on test Macs. Apple does not notarize self-signed apps, so this setup is
for controlled testing. Use the same certificate for the initial installation and every update;
ad-hoc signatures do not provide that persistent identity.

Create a **Self Signed Root** certificate of type **Code Signing** with Keychain Access's
Certificate Assistant. Export its identity (certificate and private key) as a password-protected
`.p12`, and export the public certificate as `.cer`. Store these files under `.context/` and
configure these repository Actions secrets:

| Secret                 | Value                                    |
| ---------------------- | ---------------------------------------- |
| `CSC_LINK`             | Base64-encoded `.p12` signing identity   |
| `CSC_KEY_PASSWORD`     | Password used when exporting the `.p12`  |
| `MAC_SELF_SIGNED_CERT` | Base64-encoded public `.cer` certificate |

The local signing action trusts the public certificate on the disposable macOS runner;
electron-builder imports the `.p12` and signs the app. Certificate trust runs with
noninteractive administrator privileges and a timeout so an authorization prompt cannot stall
the release indefinitely. It fails if no signing identity is available. No Apple Developer
account or notarization credentials are needed for these test builds.

On a test Mac, import the public certificate into Keychain Access and explicitly trust it for
code signing before testing an installed build and its update. The initial download can still
trigger Gatekeeper's unnotarized-app prompt. Certificate creation, repository secrets, and local
trust are setup steps; they are not performed by `pnpm install`.

## Windows signing

Windows signing is optional for testing. Supply `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`
repository secrets when you have a Windows signing identity. A signed, installed two-version
update must be tested before distributing the app.
