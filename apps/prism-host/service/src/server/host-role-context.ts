import type { LoadedHostIdentity } from '#auth/identity';
import type { HostLogBuffer } from '#control/log-buffer';
import type { HostDatabase } from '#database/open';
import type { HostRole } from '@prism/shared';

/** What making the host a primary or a mirror needs of the running host. */
export interface HostRoleContext {
  /** Folders the library must be inside, or `undefined` for any. */
  allowedBrowseRoots?: readonly string[];
  db: HostDatabase;
  getHostIdentity: () => LoadedHostIdentity;
  logBuffer?: HostLogBuffer;
  onHostStateChanged: () => void;
  /** Opens the library again for the host's new role. */
  onLibraryConfigured: (identity: LoadedHostIdentity) => Promise<void>;
  prismVersion: string;
  refreshHostIdentity: () => LoadedHostIdentity;
}

/** The host's role after making it a primary or a mirror, or why it kept the one it had. */
export type NewRoleResult =
  | { hostRole: HostRole; kind: 'ok' }
  | { kind: 'error'; message: string; status: number };
