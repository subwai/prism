import type { HostConnectionState, UpdateState } from '@prism/host-ipc';
import type { HostControlStatus } from '@prism/host-service/control';

/** Action identifiers emitted by the status icon's menu. */
export type StatusMenuActionId =
  | 'check-for-updates'
  | 'copy-setup-code'
  | 'install-update'
  | 'open-window'
  | 'quit'
  | 'restart-host'
  | 'start-host'
  | 'stop-host';

/** Plain, platform-independent descriptor for one item in the native status icon menu. */
export type StatusMenuEntry =
  | { kind: 'status'; label: string }
  | { kind: 'separator' }
  | {
      badge?: { count: number; type: 'updates' };
      enabled: boolean;
      id: StatusMenuActionId;
      kind: 'action';
      label: string;
    };

function formatInteger(value: number): string {
  return value.toLocaleString('en-US');
}

/** Returns true once the host has at least one active (non-revoked) owner device. */
export function hasActiveOwner(status: HostControlStatus): boolean {
  return status.devices.some((device) => device.role === 'owner' && device.revokedAtMs === null);
}

/** Formats the concise live status string used for both the status icon's tooltip and menu header. */
export function formatStatusSummary(connection: HostConnectionState): string {
  switch (connection.kind) {
    case 'starting': {
      return 'Prism Host — Starting…';
    }
    case 'stopped': {
      return 'Prism Host — Stopped';
    }
    case 'error': {
      return 'Prism Host — Error';
    }
    case 'connected': {
      return formatConnectedSummary(connection.status);
    }
    // No default
  }
}

function formatConnectedSummary(status: HostControlStatus): string {
  if (!hasActiveOwner(status)) {
    return 'Prism Host — Waiting for setup';
  }
  if (status.libraryRootPath !== null && !status.libraryOnline) {
    return 'Prism Host — Library offline';
  }
  const { activity } = status;
  if (activity.walk !== null) {
    return `Prism Host — Indexing ${formatInteger(activity.walk.looked)} folders (${formatInteger(activity.walk.found)} items)`;
  }
  if (activity.details !== null && activity.details.read < activity.details.photos) {
    return `Prism Host — Reading details (${formatInteger(activity.details.read)} / ${formatInteger(activity.details.photos)})`;
  }
  if (activity.packedThumbnails !== null) {
    return `Prism Host — Making thumbnails (${formatInteger(activity.packedThumbnails.built)} / ${formatInteger(activity.packedThumbnails.total)})`;
  }
  if (activity.snapshotBuilding) {
    return 'Prism Host — Building snapshot…';
  }
  if (activity.connectedClients > 0) {
    const noun = activity.connectedClients === 1 ? 'client' : 'clients';
    return `Prism Host — Ready · ${formatInteger(activity.connectedClients)} ${noun} connected`;
  }
  if (status.libraryRootPath === null) {
    return 'Prism Host — Choose a library folder';
  }
  return 'Prism Host — Ready';
}

function buildUpdateEntry(updateState: UpdateState): StatusMenuEntry {
  if (updateState === 'ready') {
    return {
      badge: { count: 1, type: 'updates' },
      enabled: true,
      id: 'install-update',
      kind: 'action',
      label: 'Restart to Update',
    };
  }
  return {
    enabled: updateState === 'idle',
    id: 'check-for-updates',
    kind: 'action',
    label: {
      checking: 'Checking for Updates…',
      downloading: 'Downloading Update…',
      idle: 'Check for Updates',
    }[updateState],
  };
}

/** Builds the native status icon menu items for the current connection state and supervision mode. */
export function buildStatusMenu(options: {
  connection: HostConnectionState;
  startedByApp: boolean;
  updateState?: UpdateState;
  nowMs?: number;
}): StatusMenuEntry[] {
  const { connection, startedByApp } = options;
  const updateState = options.updateState ?? 'idle';
  const nowMs = options.nowMs ?? Date.now();
  const entries: StatusMenuEntry[] = [
    { kind: 'status', label: formatStatusSummary(connection) },
    { enabled: true, id: 'open-window', kind: 'action', label: 'Open Prism Host…' },
  ];

  if (
    connection.kind === 'connected' &&
    connection.status.pairingWindow !== null &&
    connection.status.pairingWindow.expiresAtMs > nowMs
  ) {
    entries.push({
      enabled: true,
      id: 'copy-setup-code',
      kind: 'action',
      label: `Copy Setup Code (${connection.status.pairingWindow.code})`,
    });
  }

  entries.push({ kind: 'separator' });

  const isRunning = connection.kind === 'connected' || connection.kind === 'starting';
  if (isRunning) {
    entries.push(
      {
        enabled: connection.kind === 'connected',
        id: 'restart-host',
        kind: 'action',
        label: 'Restart Host',
      },
      {
        enabled: connection.kind === 'connected',
        id: 'stop-host',
        kind: 'action',
        label: 'Stop Host',
      },
    );
  } else {
    entries.push(
      { enabled: true, id: 'start-host', kind: 'action', label: 'Start Host' },
      { enabled: false, id: 'stop-host', kind: 'action', label: 'Stop Host' },
    );
  }

  entries.push(
    { kind: 'separator' },
    buildUpdateEntry(updateState),
    { kind: 'separator' },
    {
      enabled: true,
      id: 'quit',
      kind: 'action',
      label: startedByApp ? 'Quit Prism Host' : 'Quit (Host Keeps Running)',
    },
  );

  return entries;
}
