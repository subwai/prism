import { FolderPickerDialog } from '#renderer/components/folder-picker-dialog';
import { NetworkStatusCard } from '#renderer/components/network-status-card';
import { WakeOnLanCard } from '#renderer/components/wake-on-lan-card';
import type { HostTrayAPI, HostTrayState } from '#shared/ipc';
import { Button, EmptyState, Select, type SelectOption, TextField } from '@prism/design-system';
import type { KeepAwakeMode, PersistedHostSettings } from '@prism/host/control';
import { errorMessage } from '@prism/shared';
import type { HostFolderBrowseResponse } from '@prism/sync';
import { FolderOpen, Save, SlidersHorizontal } from 'lucide-react';
import { useId, useState } from 'react';

const KEEP_AWAKE_OPTIONS: SelectOption<KeepAwakeMode>[] = [
  { label: 'Off', value: 'off' },
  { label: 'While active or clients connected', value: 'active' },
  { label: 'Always', value: 'always' },
];

interface SettingsTabProps {
  api: HostTrayAPI;
  state: HostTrayState;
}

function ToggleRow({
  checked,
  description,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  description: string;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  const inputId = useId();
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={inputId} className="text-label block cursor-pointer text-sm font-medium">
          {label}
        </label>
        <span className="text-label-tertiary block text-xs">{description}</span>
      </div>
      <input
        id={inputId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        className="accent-accent size-4 cursor-pointer"
      />
    </div>
  );
}

/** Tab 3: Library folder picker, LAN/remote reachability status, and host settings controls. */
export function SettingsTab({ api, state }: SettingsTabProps) {
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftPort, setDraftPort] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [pickerState, setPickerState] = useState<{
    initialBrowse: HostFolderBrowseResponse | null;
    initialError: string | null;
    open: boolean;
  }>({ initialBrowse: null, initialError: null, open: false });

  const status = state.connection.kind === 'connected' ? state.connection.status : null;
  if (!status) {
    return (
      <div className="border-separator bg-fill rounded-card border p-8">
        <EmptyState
          title="Host disconnected"
          description="Connect to Prism Host to change settings."
        />
      </div>
    );
  }

  const nameValue = draftName ?? status.settings.name;
  const portValue = draftPort ?? String(status.settings.port);
  const hasUnsavedIdentity =
    nameValue.trim() !== status.settings.name || portValue.trim() !== String(status.settings.port);

  const persistPatch = async (patch: PersistedHostSettings, clearDrafts = false): Promise<void> => {
    setSaving(true);
    setError(null);
    setSavedNotice(null);
    try {
      const result = await api.updateSettings(patch);
      if (clearDrafts) {
        setDraftName(null);
        setDraftPort(null);
      }
      setSavedNotice(
        result.restartRequired
          ? 'Saved. Restart Prism Host to apply the new port.'
          : 'Settings saved.',
      );
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  const saveIdentity = async (): Promise<void> => {
    const trimmedName = nameValue.trim();
    if (!trimmedName) {
      setError('Host name cannot be empty.');
      return;
    }
    const parsedPort = Number(portValue.trim());
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65_535) {
      setError('Port must be a whole number between 0 and 65535.');
      return;
    }
    await persistPatch({ name: trimmedName, port: parsedPort }, true);
  };

  const openFolderPicker = async (): Promise<void> => {
    setError(null);
    try {
      const initialBrowse = await api.browseFolders(status.libraryRootPath);
      setPickerState({ initialBrowse, initialError: null, open: true });
    } catch (browseError) {
      setPickerState({
        initialBrowse: null,
        initialError: errorMessage(browseError),
        open: true,
      });
    }
  };

  const toggleStartOnLogin = async (enabled: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await api.setStartOnLogin(enabled);
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="border-separator bg-fill rounded-card flex flex-col gap-2 border p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderOpen size={15} className="text-label-secondary" />
            <h2 className="eyebrow">Library Folder</h2>
          </div>
          <Button
            onClick={() => {
              openFolderPicker().catch(() => null);
            }}
          >
            Choose Folder…
          </Button>
        </div>
        <p className="text-label truncate text-sm select-text">
          {status.libraryRootPath ?? 'No library folder configured yet.'}
        </p>
      </section>

      <NetworkStatusCard status={status} />

      <WakeOnLanCard lanMacAddress={status.lanMacAddress ?? null} />

      <section className="border-separator bg-fill rounded-card flex flex-col gap-3 border p-3.5">
        <div className="flex items-center gap-2">
          <SlidersHorizontal size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Host Configuration</h2>
        </div>

        <form
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] items-end gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            saveIdentity().catch(() => null);
          }}
        >
          <TextField
            label="Host Name"
            value={nameValue}
            onChange={setDraftName}
            disabled={saving}
          />
          <TextField
            label="Port"
            value={portValue}
            onChange={setDraftPort}
            disabled={saving}
            hint="Changing port requires a restart"
          />
          <Button
            type="submit"
            variant="primary"
            disabled={saving || !hasUnsavedIdentity}
            className="mb-5 px-3 py-1.5"
          >
            <Save />
            Save
          </Button>
        </form>

        <div className="divide-separator border-separator divide-y border-t pt-1">
          <ToggleRow
            label="Local network discovery (mDNS)"
            description="Announce this host automatically to Prism apps on your home Wi-Fi or Ethernet."
            checked={status.settings.announce}
            disabled={saving}
            onChange={(checked) => {
              persistPatch({ announce: checked }).catch(() => null);
            }}
          />
          <ToggleRow
            label="Automatic remote access"
            description="Request router port forwarding (PCP, NAT-PMP, UPnP) once an owner is paired."
            checked={status.settings.remoteAccess}
            disabled={saving}
            onChange={(checked) => {
              persistPatch({ remoteAccess: checked }).catch(() => null);
            }}
          />
          <div className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1">
              <span className="text-label block text-sm font-medium">Keep computer awake</span>
              <span className="text-label-tertiary block text-xs">
                Prevent system sleep while serving or indexing your photo library.
              </span>
            </div>
            <Select
              label="Keep computer awake"
              value={status.settings.keepAwake}
              options={KEEP_AWAKE_OPTIONS}
              disabled={saving}
              onChange={(mode) => {
                persistPatch({ keepAwake: mode }).catch(() => null);
              }}
            />
          </div>
          <ToggleRow
            label="Start on login"
            description="Launch Prism Host in the system tray automatically when you sign in."
            checked={state.startOnLogin}
            disabled={saving}
            onChange={(checked) => {
              toggleStartOnLogin(checked).catch(() => null);
            }}
          />
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-field bg-danger-fill text-danger px-2.5 py-1.5 text-sm"
          >
            {error}
          </p>
        )}
        {savedNotice && !error && (
          <p role="status" className="text-accent text-xs">
            {savedNotice}
          </p>
        )}
      </section>

      {pickerState.open && (
        <FolderPickerDialog
          api={api}
          initialBrowse={pickerState.initialBrowse}
          initialError={pickerState.initialError}
          onClose={() => {
            setPickerState({ initialBrowse: null, initialError: null, open: false });
          }}
          onSelected={() => {
            setSavedNotice('Library folder updated.');
          }}
        />
      )}
    </div>
  );
}
