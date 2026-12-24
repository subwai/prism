import { DEVICE_ROLE_OPTIONS, formatRelativeTime } from '#format';
import { useHostChange } from '#use-host-change';
import { Badge, Button, Select, TextField } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import type { DeviceRole } from '@prism/shared';
import type { PairedDevice } from '@prism/sync';
import { Check, Pencil, ShieldOff, X } from 'lucide-react';
import { useState } from 'react';

interface DeviceRowProps {
  api: HostAppAPI;
  device: PairedDevice;
  nowMs: number;
}

/** Paired device item with inline rename, role selector, revoke action, and error feedback. */
export function DeviceRow({ api, device, nowMs }: DeviceRowProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(device.name);
  const { busy, clearError, error, run } = useHostChange();
  const { deviceId } = device;

  const saveName = async (): Promise<void> => {
    const worked = await run(async () => {
      const name = draftName.trim();
      if (!name) {
        throw new Error('Device name cannot be empty.');
      }
      await api.renameDevice({ deviceId, name });
    });
    if (worked) {
      setEditing(false);
    }
  };

  const changeRole = async (role: DeviceRole): Promise<void> => {
    if (role !== device.role) {
      await run(() => api.updateDeviceRole({ deviceId, role }));
    }
  };

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {editing ? (
          <form
            className="flex min-w-0 flex-1 items-end gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              saveName().catch(() => null);
            }}
          >
            <div className="min-w-0 flex-1">
              <TextField
                label="Device name"
                value={draftName}
                onChange={setDraftName}
                disabled={busy}
                autoFocus
              />
            </div>
            <Button type="submit" variant="primary" disabled={busy} className="px-2.5 py-1.5">
              <Check />
              Save
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setDraftName(device.name);
                clearError();
              }}
            >
              <X />
              Cancel
            </Button>
          </form>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-label truncate font-medium">{device.name}</span>
              <Badge className={device.role === 'owner' ? 'border-accent/50 text-accent' : ''}>
                {device.role}
              </Badge>
            </div>
            <p className="text-label-tertiary mt-0.5 text-xs">
              Last seen: {formatRelativeTime(device.lastSeenMs, nowMs)}
            </p>
          </div>
        )}

        {!editing && (
          <div className="flex items-center gap-1.5">
            <Select
              label={`Role for ${device.name}`}
              value={device.role}
              options={DEVICE_ROLE_OPTIONS}
              disabled={busy}
              onChange={changeRole}
            />
            <Button
              disabled={busy}
              onClick={() => {
                setDraftName(device.name);
                setEditing(true);
                clearError();
              }}
            >
              <Pencil />
              Rename
            </Button>
            <Button
              disabled={busy}
              className="text-danger not-disabled:hover:bg-danger-fill not-disabled:hover:text-danger"
              onClick={() => run(() => api.revokeDevice(deviceId))}
            >
              <ShieldOff />
              Revoke
            </Button>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-xs">
          {error}
        </p>
      )}
    </li>
  );
}
