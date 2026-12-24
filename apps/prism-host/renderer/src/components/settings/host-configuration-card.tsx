import { ErrorText } from '#components/error-text';
import { HostIdentityForm } from '#components/settings/host-identity-form';
import { ToggleRow } from '#components/toggle-row';
import type { HostChange } from '#use-host-change';
import { Select, type SelectOption } from '@prism/design-system';
import type {
  HostAppAPI,
  HostAppState,
  HostControlStatus,
  KeepAwakeMode,
  PersistedHostSettings,
} from '@prism/host-ipc';
import { SlidersHorizontal } from 'lucide-react';

const KEEP_AWAKE_OPTIONS: SelectOption<KeepAwakeMode>[] = [
  { label: 'Off', value: 'off' },
  { label: 'While active or clients connected', value: 'active' },
  { label: 'Always', value: 'always' },
];

/** The host's name, port, network and power settings, each saved as it changes. */
export function HostConfigurationCard({
  api,
  change,
  notice,
  onNotice,
  state,
  settings,
}: {
  api: HostAppAPI;
  change: HostChange;
  /** What was last saved, or `null`. */
  notice: string | null;
  onNotice: (notice: string | null) => void;
  state: HostAppState;
  settings: HostControlStatus['settings'];
}) {
  const { busy, error, run } = change;

  const save = (read: () => PersistedHostSettings): Promise<boolean> => {
    onNotice(null);
    return run(async () => {
      const { restartRequired } = await api.updateSettings(read());
      onNotice(
        restartRequired ? 'Saved. Restart Prism Host to apply the new port.' : 'Settings saved.',
      );
    });
  };

  return (
    <section className="border-separator bg-fill rounded-card flex flex-col gap-3 border p-3.5">
      <div className="flex items-center gap-2">
        <SlidersHorizontal size={15} className="text-label-secondary" />
        <h2 className="eyebrow">Host Configuration</h2>
      </div>

      <HostIdentityForm busy={busy} onSave={save} settings={settings} />

      <div className="divide-separator border-separator divide-y border-t pt-1">
        <ToggleRow
          label="Local network discovery (mDNS)"
          description="Announce this host automatically to Prism apps on your home Wi-Fi or Ethernet."
          checked={settings.announce}
          disabled={busy}
          onChange={(announce) => save(() => ({ announce }))}
        />
        <ToggleRow
          label="Automatic remote access"
          description="Request router port forwarding (PCP, NAT-PMP, UPnP) once an owner is paired."
          checked={settings.remoteAccess}
          disabled={busy}
          onChange={(remoteAccess) => save(() => ({ remoteAccess }))}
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
            value={settings.keepAwake}
            options={KEEP_AWAKE_OPTIONS}
            disabled={busy}
            onChange={(keepAwake) => save(() => ({ keepAwake }))}
          />
        </div>
        <ToggleRow
          label="Start on login"
          description="Open Prism Host automatically when you sign in."
          checked={state.startOnLogin}
          disabled={busy}
          onChange={(enabled) => run(() => api.setStartOnLogin(enabled))}
        />
        <div className="py-2">
          <span className="text-label block text-sm font-medium">Data folder</span>
          <span className="text-label-tertiary block text-xs wrap-anywhere select-text">
            {state.dataDir}
          </span>
        </div>
      </div>

      {error && <ErrorText>{error}</ErrorText>}
      {notice && !error && (
        <p role="status" className="text-accent text-xs">
          {notice}
        </p>
      )}
    </section>
  );
}
