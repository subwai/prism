import { MirrorCopyCard } from '#components/library/mirror-copy-card';
import { OwnerEditsCard } from '#components/library/owner-edits-card';
import { StatusDetailsGrid } from '#components/status-details-grid';
import { formatHostRole } from '#format';
import { Badge, Button, EmptyState, Spinner } from '@prism/design-system';
import type { HostAppAPI, HostAppState, HostConnectionState } from '@prism/host-ipc';
import { Play, RotateCw, Square } from 'lucide-react';
import { useState } from 'react';

interface StatusTabProps {
  api: HostAppAPI;
  onOpenSettings: () => void;
  state: HostAppState;
}

function connectionHeading(connection: HostConnectionState): string {
  switch (connection.kind) {
    case 'connected': {
      return 'Prism Host Online';
    }
    case 'starting': {
      return 'Starting Prism Host';
    }
    case 'error': {
      return 'Host Error';
    }
    case 'stopped': {
      return 'Prism Host Stopped';
    }
    // No default
  }
}

/** Tab 1: Host status banner, lifecycle controls, library health, and live indexing progress. */
export function StatusTab({ api, onOpenSettings, state }: StatusTabProps) {
  const [busyAction, setBusyAction] = useState<'restart' | 'start' | 'stop' | null>(null);
  const { connection, startedByApp } = state;

  const runAction = async (kind: 'restart' | 'start' | 'stop'): Promise<void> => {
    setBusyAction(kind);
    try {
      switch (kind) {
        case 'start': {
          await api.startHost();
          break;
        }
        case 'restart': {
          await api.restartHost();
          break;
        }
        case 'stop': {
          await api.stopHost();
          break;
        }
        // No default
      }
    } finally {
      setBusyAction(null);
    }
  };

  const isConnected = connection.kind === 'connected';
  const isStarting = connection.kind === 'starting';

  return (
    <div className="flex flex-col gap-3">
      <section className="border-separator bg-fill rounded-card flex flex-wrap items-center justify-between gap-3 border p-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {isStarting && <Spinner size={13} />}
            <h2 className="text-md font-semibold">{connectionHeading(connection)}</h2>
            <Badge className={isConnected ? 'border-accent/50 text-accent' : ''}>
              {startedByApp ? 'Started by this app' : 'External service'}
            </Badge>
          </div>
          <p className="text-label-secondary mt-0.5 text-sm wrap-anywhere">
            {connection.kind === 'connected'
              ? `${formatHostRole(connection.status.role)} · PID ${connection.status.pid}`
              : connection.message}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isConnected && !isStarting && (
            <Button
              variant="primary"
              disabled={busyAction !== null}
              className="px-3 py-1.5"
              onClick={() => {
                runAction('start').catch(() => null);
              }}
            >
              <Play />
              {busyAction === 'start' ? 'Starting…' : 'Start Host'}
            </Button>
          )}
          <Button
            disabled={!isConnected || busyAction !== null}
            onClick={() => {
              runAction('restart').catch(() => null);
            }}
          >
            <RotateCw />
            {busyAction === 'restart' ? 'Restarting…' : 'Restart'}
          </Button>
          <Button
            disabled={!isConnected || busyAction !== null}
            onClick={() => {
              runAction('stop').catch(() => null);
            }}
          >
            <Square />
            {busyAction === 'stop' ? 'Stopping…' : 'Stop'}
          </Button>
        </div>
      </section>

      {connection.kind === 'connected' ? (
        <>
          {connection.status.role === 'mirror' && <MirrorCopyCard api={api} />}
          {connection.status.role === 'primary' && (
            <OwnerEditsCard api={api} devices={connection.status.devices} />
          )}
          <StatusDetailsGrid onOpenSettings={onOpenSettings} status={connection.status} />
        </>
      ) : (
        <div className="border-separator bg-fill rounded-card border p-8">
          <EmptyState
            title={
              connection.kind === 'starting'
                ? 'Waiting for Prism Host…'
                : 'Prism Host is not running'
            }
            description="Start Prism Host above to inspect library indexing and connected clients."
          />
        </div>
      )}
    </div>
  );
}
