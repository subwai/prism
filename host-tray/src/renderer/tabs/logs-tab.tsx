import { formatLogsForClipboard, formatLogTime } from '#renderer/format';
import type { HostTrayAPI, HostTrayState } from '#shared/ipc';
import { Badge, Button, cn, EmptyState, Select, type SelectOption } from '@prism/design-system';
import type { HostLogCategory, HostLogLevel } from '@prism/host/control';
import { Check, Copy, Trash2 } from 'lucide-react';
import { useState } from 'react';

type LogCategoryFilter = 'all' | HostLogCategory;

const CATEGORY_OPTIONS: SelectOption<LogCategoryFilter>[] = [
  { label: 'All categories', value: 'all' },
  { label: 'server', value: 'server' },
  { label: 'auth', value: 'auth' },
  { label: 'discovery', value: 'discovery' },
  { label: 'remote-access', value: 'remote-access' },
  { label: 'library', value: 'library' },
  { label: 'snapshots', value: 'snapshots' },
];

function levelClassName(level: HostLogLevel): string {
  switch (level) {
    case 'error': {
      return 'text-danger';
    }
    case 'warn': {
      return 'text-warning';
    }
    case 'info': {
      return 'text-label-secondary';
    }
    // No default
  }
}

interface LogsTabProps {
  api: HostTrayAPI;
  state: HostTrayState;
}

/** Tab 4: Live tail of structured host logs with category filtering, clipboard copy, and clear. */
export function LogsTab({ api, state }: LogsTabProps) {
  const [category, setCategory] = useState<LogCategoryFilter>('all');
  const [copied, setCopied] = useState(false);

  const visibleLogs =
    category === 'all' ? state.logs : state.logs.filter((entry) => entry.category === category);

  const copyLogs = async (): Promise<void> => {
    await api.copyText(formatLogsForClipboard(visibleLogs));
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 2000);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select
          label="Category"
          value={category}
          options={CATEGORY_OPTIONS}
          onChange={setCategory}
        />
        <div className="flex items-center gap-1.5">
          <Button
            disabled={visibleLogs.length === 0}
            onClick={() => {
              copyLogs().catch(() => null);
            }}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? 'Copied' : 'Copy Logs'}
          </Button>
          <Button
            disabled={state.logs.length === 0}
            onClick={() => {
              api.clearLogsView().catch(() => null);
            }}
          >
            <Trash2 />
            Clear View
          </Button>
        </div>
      </div>

      <div className="border-separator bg-content rounded-card min-h-0 flex-1 overflow-y-auto border">
        {visibleLogs.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8">
            <EmptyState
              title="No log entries to show"
              description="Live host events will appear here as activity occurs."
            />
          </div>
        ) : (
          <ul className="divide-separator divide-y font-mono text-xs select-text">
            {visibleLogs.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2 px-3 py-1.5">
                <span className="text-label-tertiary shrink-0 tabular-nums">
                  {formatLogTime(entry.timeMs)}
                </span>
                <span
                  className={cn(
                    'w-10 shrink-0 font-semibold uppercase',
                    levelClassName(entry.level),
                  )}
                >
                  {entry.level}
                </span>
                <Badge className="shrink-0">{entry.category}</Badge>
                <span className="text-label min-w-0 flex-1 break-words">{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
