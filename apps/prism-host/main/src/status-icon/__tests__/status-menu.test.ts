import { buildStatusMenu, formatStatusSummary } from '#status-icon/status-menu';
import { makeStatus } from '#supervisor/__tests__/host-supervisor.test';
import type { HostConnectionState } from '@prism/host-ipc';
import { describe, expect, it } from 'vitest';

describe('status icon tooltip and menu formatting', () => {
  it('formats live tooltips across connection and activity states', () => {
    const starting: HostConnectionState = {
      kind: 'starting',
      message: 'Starting…',
      startedByApp: true,
    };
    expect(formatStatusSummary(starting)).toBe('Prism Host — Starting…');

    expect(formatStatusSummary({ kind: 'stopped', message: 'Stopped', startedByApp: false })).toBe(
      'Prism Host — Stopped',
    );

    expect(
      formatStatusSummary({
        kind: 'connected',
        startedByApp: true,
        status: makeStatus({ devices: [] }),
      }),
    ).toBe('Prism Host — Waiting for setup');

    const baseStatus = makeStatus();
    const indexingStatus = makeStatus({
      activity: {
        ...baseStatus.activity,
        walk: { found: 167_033, fullRead: false, looked: 12_124 },
      },
    });
    expect(
      formatStatusSummary({ kind: 'connected', startedByApp: true, status: indexingStatus }),
    ).toBe('Prism Host — Indexing 12,124 folders (167,033 items)');

    const connectedClientStatus = makeStatus({
      activity: { ...baseStatus.activity, connectedClients: 1 },
    });
    expect(
      formatStatusSummary({
        kind: 'connected',
        startedByApp: false,
        status: connectedClientStatus,
      }),
    ).toBe('Prism Host — Ready · 1 client connected');
  });

  it('includes Copy Setup Code only while a pairing window is active and labels Quit accurately', () => {
    const nowMs = 1_700_000_000_000;
    const withCode = buildStatusMenu({
      connection: {
        kind: 'connected',
        startedByApp: true,
        status: makeStatus({
          pairingWindow: {
            code: 'ABCD-EFGH',
            expiresAtMs: nowMs + 60_000,
            maxAttempts: 5,
            role: 'owner',
          },
        }),
      },
      nowMs,
      startedByApp: true,
    });

    expect(
      withCode.some(
        (item) => item.kind === 'action' && item.label === 'Copy Setup Code (ABCD-EFGH)',
      ),
    ).toBe(true);
    expect(
      withCode.some((item) => item.kind === 'action' && item.label === 'Quit Prism Host'),
    ).toBe(true);

    const externalStopped = buildStatusMenu({
      connection: { kind: 'stopped', message: 'Stopped', startedByApp: false },
      nowMs,
      startedByApp: false,
    });
    expect(
      externalStopped.some((item) => item.kind === 'action' && item.id === 'copy-setup-code'),
    ).toBe(false);
    expect(
      externalStopped.some((item) => item.kind === 'action' && item.label === 'Start Host'),
    ).toBe(true);
    expect(
      externalStopped.some(
        (item) => item.kind === 'action' && item.label === 'Quit (Host Keeps Running)',
      ),
    ).toBe(true);
  });
});
