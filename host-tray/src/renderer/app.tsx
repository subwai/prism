import { LogsTab } from '#renderer/tabs/logs-tab';
import { PairingTab } from '#renderer/tabs/pairing-tab';
import { SettingsTab } from '#renderer/tabs/settings-tab';
import { StatusTab } from '#renderer/tabs/status-tab';
import { useTrayState } from '#renderer/tray-store';
import type { HostTrayAPI } from '#shared/ipc';
import { Banner, Button, cn, PrismMark, Window } from '@prism/design-system';
import {
  Activity,
  AlertTriangle,
  KeyRound,
  RotateCw,
  ScrollText,
  SlidersHorizontal,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';

type TrayTabId = 'logs' | 'pairing' | 'settings' | 'status';

interface TabDescriptor {
  icon: ReactNode;
  id: TrayTabId;
  label: string;
}

const TABS: readonly TabDescriptor[] = [
  { icon: <Activity />, id: 'status', label: 'Status & Activity' },
  { icon: <KeyRound />, id: 'pairing', label: 'Pairing & Devices' },
  { icon: <SlidersHorizontal />, id: 'settings', label: 'Settings & Network' },
  { icon: <ScrollText />, id: 'logs', label: 'Logs' },
];

export interface HostTrayAppProps {
  /** Injectable preload bridge for Vitest Browser Mode component tests. */
  api?: HostTrayAPI;
}

/** Compact settings & live status window for Prism Host, built on `@prism/design-system`. */
export function HostTrayApp({ api = globalThis.hostTray }: HostTrayAppProps) {
  const state = useTrayState(api);
  const [activeTab, setActiveTab] = useState<TrayTabId>('status');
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
          'drag border-separator flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2.5',
          api.platform === 'darwin' && 'pl-traffic-lights',
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <PrismMark className="size-6 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-md text-label truncate font-semibold">{hostTitle}</h1>
            <p className="text-label-tertiary truncate text-xs">{state.dataDir || 'Local host'}</p>
          </div>
        </div>

        <div aria-label="Prism Host sections" role="tablist" className="no-drag flex gap-1">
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
    </Window>
  );
}
