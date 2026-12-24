import {
  changeHostPairedDeviceRole,
  type DeviceMutationResult,
  renameHostPairedDevice,
  revokeHostPairedDevice,
} from '#auth/devices';
import {
  closeHostPairingWindow,
  openHostPairingWindow,
  type PairingState,
} from '#auth/pairing-window';
import type { HostLogBuffer } from '#control/log-buffer';
import type { ControlPairingWindow } from '#control/types';
import type { HostDatabase } from '#database/open';
import type { HostLibraryRuntime } from '#library/host-library';
import type { DeviceRole } from '@prism/shared';

// What an owner can change about who may use the host, whether they ask over the network or at the
// host itself. Each change is logged, and shown at once wherever the host's state is on screen.

/** What an owner's change works with. */
export interface OwnerActionContext {
  db: HostDatabase;
  getLibraryRuntime: () => HostLibraryRuntime | null;
  logBuffer?: HostLogBuffer;
  nowMs: () => number;
  onHostStateChanged: () => void;
  pairingState: PairingState;
}

/** Opens a pairing window for one new device, which gets the role `role`. */
export function openPairingWindow(
  context: OwnerActionContext,
  { role, ttlMs }: { role: DeviceRole; ttlMs?: number },
): ControlPairingWindow {
  const opened = openHostPairingWindow(context.pairingState, {
    nowMs: context.nowMs(),
    role,
    ttlMs,
  });
  context.logBuffer?.info('auth', `Opened ${opened.role} pairing window.`);
  context.onHostStateChanged();
  return {
    code: opened.formattedCode,
    expiresAtMs: opened.expiresAtMs,
    maxAttempts: opened.maxAttempts,
    role: opened.role,
  };
}

/** Closes the pairing window. Answers whether one was open. */
export function closePairingWindow(context: OwnerActionContext): boolean {
  const closed = closeHostPairingWindow(context.pairingState, context.nowMs());
  if (closed) {
    context.logBuffer?.info('auth', 'Closed active pairing window.');
    context.onHostStateChanged();
  }
  return closed;
}

/** Gives a paired device another name. */
export function renameDevice(
  context: OwnerActionContext,
  change: { deviceId: string; name: string },
): DeviceMutationResult {
  const outcome = renameHostPairedDevice(context.db, change);
  if (outcome.kind === 'ok') {
    context.logBuffer?.info('auth', `Renamed device "${outcome.device.name}".`);
    context.onHostStateChanged();
  }
  return outcome;
}

/**
 * Gives a paired device another role, unless that leaves the host without an owner. Its Prism hears
 * of it at once if it has the library open.
 */
export function changeDeviceRole(
  context: OwnerActionContext,
  change: { deviceId: string; role: DeviceRole },
): DeviceMutationResult {
  const outcome = changeHostPairedDeviceRole(context.db, { ...change, actorRole: 'owner' });
  if (outcome.kind === 'ok') {
    const { name, role } = outcome.device;
    context.logBuffer?.info('auth', `Changed role of "${name}" to ${role}.`);
    context.onHostStateChanged();
    context.getLibraryRuntime()?.askDevicesToCheckRoles();
  }
  return outcome;
}

/** Ends a paired device's access, unless that leaves the host without an owner. */
export function revokeDevice(context: OwnerActionContext, deviceId: string): DeviceMutationResult {
  const outcome = revokeHostPairedDevice(context.db, {
    actorRole: 'owner',
    deviceId,
    nowMs: context.nowMs(),
  });
  if (outcome.kind === 'ok') {
    context.logBuffer?.info('auth', `Revoked device "${outcome.device.name}".`);
    context.onHostStateChanged();
  }
  return outcome;
}
