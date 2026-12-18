import { formatRelativeTime } from '#renderer/format';
import type { HostTrayAPI } from '#shared/ipc';
import { Badge, Button, Select, type SelectOption, TextField } from '@prism/design-system';
import { errorMessage } from '@prism/shared';
import type { DeviceRole, PairedDevice } from '@prism/sync';
import { Check, Pencil, ShieldOff, X } from 'lucide-react';
import { useState } from 'react';

const ROLE_OPTIONS: SelectOption<DeviceRole>[] = [
  { label: 'Owner', value: 'owner' },
  { label: 'Member', value: 'member' },
  { label: 'Viewer', value: 'viewer' },
];

interface DeviceRowProps {
  api: HostTrayAPI;
  device: PairedDevice;
  nowMs: number;
}

/** Paired device item with inline rename, role selector, revoke action, and error feedback. */
export function DeviceRow({ api, device, nowMs }: DeviceRowProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(device.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRevoked = device.revokedAtMs !== null;

  const saveName = async (): Promise<void> => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setError('Device name cannot be empty.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.renameDevice({ deviceId: device.deviceId, name: trimmed });
      setEditing(false);
    } catch (renameError) {
      setError(errorMessage(renameError));
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (nextRole: DeviceRole): Promise<void> => {
    if (nextRole === device.role) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.updateDeviceRole({ deviceId: device.deviceId, role: nextRole });
    } catch (roleError) {
      setError(errorMessage(roleError));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api.revokeDevice(device.deviceId);
    } catch (revokeError) {
      setError(errorMessage(revokeError));
    } finally {
      setBusy(false);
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
                setError(null);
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
              {isRevoked && (
                <Badge className="border-danger-border bg-danger-fill text-danger">Revoked</Badge>
              )}
            </div>
            <p className="text-label-tertiary mt-0.5 text-xs">
              Last seen: {formatRelativeTime(device.lastSeenMs, nowMs)}
            </p>
          </div>
        )}

        {!editing && !isRevoked && (
          <div className="flex items-center gap-1.5">
            <Select
              label={`Role for ${device.name}`}
              value={device.role}
              options={ROLE_OPTIONS}
              disabled={busy}
              onChange={(nextRole) => {
                changeRole(nextRole).catch(() => null);
              }}
            />
            <Button
              disabled={busy}
              onClick={() => {
                setDraftName(device.name);
                setEditing(true);
                setError(null);
              }}
            >
              <Pencil />
              Rename
            </Button>
            <Button
              disabled={busy}
              className="text-danger not-disabled:hover:bg-danger-fill not-disabled:hover:text-danger"
              onClick={() => {
                revoke().catch(() => null);
              }}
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
