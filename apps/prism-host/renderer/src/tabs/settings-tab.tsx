import { LibraryFolderCard } from '#components/library/library-folder-card';
import { LibraryRoleCard } from '#components/library/library-role-card';
import { ThumbnailsCard } from '#components/library/thumbnails-card';
import { HostConfigurationCard } from '#components/settings/host-configuration-card';
import { NetworkStatusCard } from '#components/settings/network-status-card';
import { WakeOnLanCard } from '#components/settings/wake-on-lan-card';
import { useHostChange } from '#use-host-change';
import { EmptyState } from '@prism/design-system';
import type { HostAppAPI, HostAppState } from '@prism/host-ipc';
import { useState } from 'react';

interface SettingsTabProps {
  api: HostAppAPI;
  state: HostAppState;
}

/** Tab 3: Library folder picker, LAN/remote reachability status, and host settings controls. */
export function SettingsTab({ api, state }: SettingsTabProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const change = useHostChange();

  if (state.connection.kind !== 'connected') {
    return (
      <div className="border-separator bg-fill rounded-card border p-8">
        <EmptyState
          title="Host disconnected"
          description="Connect to Prism Host to change settings."
        />
      </div>
    );
  }
  const { status } = state.connection;
  return (
    <div className="flex flex-col gap-3">
      <LibraryFolderCard
        api={api}
        onChoosing={() => change.clearError()}
        onChosen={() => setNotice('Library folder updated.')}
        status={status}
      />
      <LibraryRoleCard api={api} status={status} />
      <ThumbnailsCard api={api} status={status} />
      <NetworkStatusCard status={status} />
      <WakeOnLanCard lanMacAddress={status.lanMacAddress ?? null} />
      <HostConfigurationCard
        api={api}
        change={change}
        notice={notice}
        onNotice={setNotice}
        settings={status.settings}
        state={state}
      />
    </div>
  );
}
