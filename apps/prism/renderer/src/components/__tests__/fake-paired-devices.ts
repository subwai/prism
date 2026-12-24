import type { AppAPI, PairedDeviceInfo } from '@prism/shared';
import { vi } from 'vitest';

function countOwners(devices: PairedDeviceInfo[]): number {
  return devices.filter(({ revokedAtMs, role }) => role === 'owner' && revokedAtMs === null).length;
}

/** The calls of `fakeHosts` about the devices paired with each host, which start as `paired`. */
export function fakePairedDevices(paired: Record<string, PairedDeviceInfo[]> = {}) {
  const devices = new Map(Object.entries(paired).map(([hostId, list]) => [hostId, [...list]]));
  return {
    listDevices: vi.fn<AppAPI['hosts']['listDevices']>((hostId) => {
      const list = devices.get(hostId);
      if (!list) {
        return Promise.reject(new Error('Could not reach host.'));
      }
      return Promise.resolve([...list]);
    }),
    renameDevice: vi.fn<AppAPI['hosts']['renameDevice']>(({ deviceId, hostId, name }) => {
      const list = devices.get(hostId) ?? [];
      const existing = list.find((device) => device.deviceId === deviceId);
      if (!existing) {
        return Promise.reject(new Error('Device not found.'));
      }
      const updated = { ...existing, name };
      devices.set(
        hostId,
        list.map((device) => (device.deviceId === deviceId ? updated : device)),
      );
      return Promise.resolve(updated);
    }),
    revokeDevice: vi.fn<AppAPI['hosts']['revokeDevice']>(({ deviceId, hostId }) => {
      const list = devices.get(hostId) ?? [];
      const target = list.find((device) => device.deviceId === deviceId);
      if (!target) {
        return Promise.reject(new Error('Device not found.'));
      }
      if (target.role === 'owner' && countOwners(list) <= 1) {
        return Promise.reject(new Error('Cannot revoke the last owner device.'));
      }
      const revoked = { ...target, revokedAtMs: Date.now() };
      devices.set(
        hostId,
        list.map((device) => (device.deviceId === deviceId ? revoked : device)),
      );
      return Promise.resolve();
    }),
    updateDeviceRole: vi.fn<AppAPI['hosts']['updateDeviceRole']>(({ deviceId, hostId, role }) => {
      const list = devices.get(hostId) ?? [];
      const target = list.find((device) => device.deviceId === deviceId);
      if (!target) {
        return Promise.reject(new Error('Device not found.'));
      }
      if (target.role === 'owner' && role !== 'owner' && countOwners(list) <= 1) {
        return Promise.reject(new Error('Cannot demote the last owner device.'));
      }
      const updated = { ...target, role };
      devices.set(
        hostId,
        list.map((device) => (device.deviceId === deviceId ? updated : device)),
      );
      return Promise.resolve(updated);
    }),
  };
}
