import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import type { HostDatabase } from '#database/open';
import { countActiveOwners } from '#repositories/paired-devices';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The installers' setup-code helpers (the Windows installer's last page and Start menu entry,
// and the Mac's `prism-host-setup-code`) read the code from this file in the data folder, so
// they never have to search the service's logs. Only the host's own account and administrators
// can read the data folder.
const SETUP_CODE_FILE_NAME = 'setup-code.json';

/** What the setup-code helpers show. */
interface SetupCodeFile {
  /** The one-time code to type in the Prism desktop app, such as `ABCD-EFGH`. */
  code: string;
  /** When the code stops working, as an ISO 8601 time. The helpers restart the host past it. */
  expiresAt: string;
  /** The host's name, as the desktop app lists it. */
  hostName: string;
}

/**
 * Writes the setup-code file while a host with no owner has its setup window open, and removes
 * it otherwise: once an owner has paired, or the window has closed.
 */
export function updateSetupCodeFile(
  host: {
    db: HostDatabase;
    nowMs: () => number;
    options: { dataDir: string };
    pairingState: PairingState;
  },
  identity: LoadedHostIdentity,
): void {
  const window = host.pairingState.activeWindow;
  const isWaitingForOwner =
    countActiveOwners(host.db) === 0 &&
    window?.role === 'owner' &&
    isPairingWindowOpen(host.pairingState, host.nowMs());
  if (!isWaitingForOwner) {
    removeSetupCodeFile(host.options.dataDir);
    return;
  }
  writeSetupCodeFile(host.options.dataDir, {
    code: window.formattedCode,
    expiresAt: new Date(window.expiresAtMs).toISOString(),
    hostName: identity.name,
  });
}

/** Removes the setup-code file, as when the host stops. */
export function removeSetupCodeFile(dataDir: string): void {
  rmSync(path.join(dataDir, SETUP_CODE_FILE_NAME), { force: true });
}

/** Writes the file whole, through a temporary file, so a helper never reads half of it. */
function writeSetupCodeFile(dataDir: string, contents: SetupCodeFile): void {
  const filePath = path.join(dataDir, SETUP_CODE_FILE_NAME);
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(contents, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporaryPath, filePath);
}
