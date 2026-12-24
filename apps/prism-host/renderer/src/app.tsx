import { useHostState } from '#host-state-store';
import { queryClientOf } from '#owner-queries';
import { LogsTab } from '#tabs/logs-tab';
import { PairingTab } from '#tabs/pairing-tab';
import { SettingsTab } from '#tabs/settings-tab';
import { StatusTab } from '#tabs/status-tab';
import { putOffHostUpdate, useHostUpdateNotice, useHostUpdateReady } from '#update-notice-store';
import { Banner, Button, cn, PrismMark, Toast, Window } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { QueryClientProvider } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  KeyRound,
  RotateCw,
  ScrollText,
  SlidersHorizontal,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';

type TabId = 'logs' | 'pairing' | 'settings' | 'status';

interface TabDescriptor {
  icon: ReactNode;
  id: TabId;
  label: string;
}

const TABS: readonly TabDescriptor[] = [
  { icon: <Activity />, id: 'status', label: 'Status' },
  { icon: <KeyRound />, id: 'pairing', label: 'Devices' },
  { icon: <SlidersHorizontal />, id: 'settings', label: 'Settings' },
  { icon: <ScrollText />, id: 'logs', label: 'Logs' },
];

export interface HostAppProps {
  /** Injectable preload bridge for Vitest Browser Mode component tests. */
  api?: HostAppAPI;
}

/** Compact settings & live status window for Prism Host, built on `@prism/design-system`. */
export function HostApp({ api = globalThis.hostApp }: HostAppProps) {
  return (
    <QueryClientProvider client={queryClientOf(api)}>
      <HostWindow api={api} />
    </QueryClientProvider>
  );
}

function HostWindow({ api }: { api: HostAppAPI }) {
  const state = useHostState(api);
  const updateNotice = useHostUpdateNotice(api);
  const updateReady = useHostUpdateReady(api);
  const [activeTab, setActiveTab] = useState<TabId>('status');
  const [restarting, setRestarting] = useState(false);

  const status = state.connection.kind === 'connected' ? state.connection.status : null;
  const hostTitle = status?.name ?? 'Prism Host';

  const handleRestart = async (): Promise<void> => {
    setRestarting(true);
    try {
      await api.restartHost();
    } finally {
      setRestarting(false);
    }
  };

  return (
    <Window className="bg-window">
      <header
        className={cn(
          'drag border-separator h-titlebar flex shrink-0 items-center justify-between gap-3 border-b pl-4 pr-window-controls',
          api.platform === 'darwin' && 'pl-traffic-lights',
        )}
      >
        <div
          className={cn('flex min-w-0 items-center gap-2.5', api.platform === 'darwin' && 'pl-3')}
        >
          <PrismMark className="size-6 shrink-0" />
          <h1 className="text-md text-label truncate font-semibold">{hostTitle}</h1>
        </div>

        <div
          aria-label="Prism Host sections"
          role="tablist"
          className="no-drag mr-4 flex shrink-0 gap-1"
        >
          {TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(tab.id);
                }}
                className={cn(
                  'rounded-control icon-sm inline-flex items-center gap-1.5 px-2.5 py-1.5 text-sm transition-colors',
                  selected
                    ? 'bg-fill-selected text-label shadow-raised font-medium'
                    : 'text-label-secondary hover:bg-fill hover:text-label',
                )}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {status?.restartRequired && (
        <Banner
          icon={<AlertTriangle size={15} />}
          action={
            <Button
              disabled={restarting}
              onClick={() => {
                handleRestart().catch(() => null);
              }}
            >
              <RotateCw />
              {restarting ? 'Restarting…' : 'Restart Host'}
            </Button>
          }
        >
          Port settings changed. Restart Prism Host to apply the new port.
        </Banner>
      )}

      <main role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
        {activeTab === 'status' && (
          <StatusTab
            api={api}
            state={state}
            onOpenSettings={() => {
              setActiveTab('settings');
            }}
          />
        )}
        {activeTab === 'pairing' && <PairingTab api={api} state={state} />}
        {activeTab === 'settings' && <SettingsTab api={api} state={state} />}
        {activeTab === 'logs' && <LogsTab api={api} state={state} />}
      </main>

      {updateNotice ? (
        <Toast tone={updateNotice.warning ? 'warning' : 'info'}>{updateNotice.message}</Toast>
      ) : (
        updateReady && (
          // Stays until the user restarts or puts it off, so the notice of a check takes its
          // place for a moment rather than covering it.
          <Toast tone="info">
            <span className="flex items-center gap-3">
              <span>An update is ready.</span>
              <Button
                onClick={() => {
                  putOffHostUpdate(api);
                }}
              >
                Later
              </Button>
              <Button
                onClick={() => {
                  api.updates.install().catch(() => null);
                }}
              >
                Restart
              </Button>
            </span>
          </Toast>
        )
      )}
    </Window>
  );
}
