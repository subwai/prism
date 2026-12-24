import { ErrorText } from '#components/error-text';
import { LibraryRoleCard } from '#components/library-role-card';
import { NetworkStatusCard } from '#components/network-status-card';
import { ThumbnailsCard } from '#components/thumbnails-card';
import { ToggleRow } from '#components/toggle-row';
import { WakeOnLanCard } from '#components/wake-on-lan-card';
import {
  Button,
  EmptyState,
  FolderPickerDialog,
  Select,
  type SelectOption,
  TextField,
} from '@prism/design-system';
import type {
  HostAppAPI,
  HostAppState,
  KeepAwakeMode,
  PersistedHostSettings,
} from '@prism/host-ipc';
import { mainProcessErrorMessage } from '@prism/shared';
import { FolderOpen, Save, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';

const KEEP_AWAKE_OPTIONS: SelectOption<KeepAwakeMode>[] = [
  { label: 'Off', value: 'off' },
  { label: 'While active or clients connected', value: 'active' },
  { label: 'Always', value: 'always' },
];

interface SettingsTabProps {
  api: HostAppAPI;
  state: HostAppState;
}

/** Tab 3: Library folder picker, LAN/remote reachability status, and host settings controls. */
export function SettingsTab({ api, state }: SettingsTabProps) {
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftPort, setDraftPort] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [isChoosingFolder, setIsChoosingFolder] = useState(false);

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
      setError(mainProcessErrorMessage(saveError));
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

  const toggleStartOnLogin = async (enabled: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await api.setStartOnLogin(enabled);
    } catch (loginError) {
      setError(mainProcessErrorMessage(loginError));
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
          {status.role !== 'mirror' && (
            <Button
              onClick={() => {
                setError(null);
                setIsChoosingFolder(true);
              }}
            >
              Choose Folder…
            </Button>
          )}
        </div>
        <p className="text-label truncate text-sm select-text">
          {status.libraryRootPath ?? 'No library folder configured yet.'}
        </p>
      </section>

      <LibraryRoleCard api={api} status={status} />

      <ThumbnailsCard api={api} status={status} />

      <NetworkStatusCard status={status} />

      <WakeOnLanCard lanMacAddress={status.lanMacAddress ?? null} />

      <section className="border-separator bg-fill rounded-card flex flex-col gap-3 border p-3.5">
        <div className="flex items-center gap-2">
          <SlidersHorizontal size={15} className="text-label-secondary" />
          <h2 className="eyebrow">Host Configuration</h2>
        </div>

        <form
          className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] items-start gap-2.5"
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
            // Down past the fields' labels, so it lines up with the fields themselves.
            className="mt-5.5 px-3 py-1.5"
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
            description="Open Prism Host automatically when you sign in."
            checked={state.startOnLogin}
            disabled={saving}
            onChange={(checked) => {
              toggleStartOnLogin(checked).catch(() => null);
            }}
          />
          <div className="py-2">
            <span className="text-label block text-sm font-medium">Data folder</span>
            <span className="text-label-tertiary block text-xs wrap-anywhere select-text">
              {state.dataDir}
            </span>
          </div>
        </div>

        {error && <ErrorText>{error}</ErrorText>}
        {savedNotice && !error && (
          <p role="status" className="text-accent text-xs">
            {savedNotice}
          </p>
        )}
      </section>

      {isChoosingFolder && (
        <FolderPickerDialog
          title="Choose Library Folder"
          confirmLabel="Use This Folder"
          source={{
            browseFolders: api.browseFolders,
            describeError: mainProcessErrorMessage,
          }}
          initialFolderPath={status.libraryRootPath}
          isMac={api.platform === 'darwin'}
          onChoose={async (folderPath) => {
            await api.setLibraryRoot(folderPath);
            setSavedNotice('Library folder updated.');
            setIsChoosingFolder(false);
          }}
          onClose={() => {
            setIsChoosingFolder(false);
          }}
        />
      )}
    </div>
  );
}
