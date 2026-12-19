import { makeStatus } from '#__tests__/host-supervisor.test';
import { buildTrayMenuModel, formatTraySummary } from '#tray-format';
import type { HostConnectionState } from '@prism/host-tray-shared';
import { describe, expect, it } from 'vitest';

describe('tray tooltip and menu formatting', () => {
  it('formats live tooltips across connection and activity states', () => {
    const starting: HostConnectionState = {
      kind: 'starting',
      managedByTray: true,
      message: 'Starting…',
    };
    expect(formatTraySummary(starting)).toBe('Prism Host — Starting…');

    expect(formatTraySummary({ kind: 'stopped', managedByTray: false, message: 'Stopped' })).toBe(
      'Prism Host — Stopped',
    );

    expect(
      formatTraySummary({
        kind: 'connected',
        managedByTray: true,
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
      formatTraySummary({ kind: 'connected', managedByTray: true, status: indexingStatus }),
    ).toBe('Prism Host — Indexing 12,124 folders (167,033 items)');

    const connectedClientStatus = makeStatus({
      activity: { ...baseStatus.activity, connectedClients: 1 },
    });
    expect(
      formatTraySummary({ kind: 'connected', managedByTray: false, status: connectedClientStatus }),
    ).toBe('Prism Host — Ready · 1 client connected');
  });

  it('includes Copy Setup Code only while a pairing window is active and labels Quit accurately', () => {
    const nowMs = 1_700_000_000_000;
    const withCode = buildTrayMenuModel({
      connection: {
        kind: 'connected',
        managedByTray: true,
        status: makeStatus({
          pairingWindow: {
            code: 'ABCD-EFGH',
            expiresAtMs: nowMs + 60_000,
            maxAttempts: 5,
            role: 'owner',
          },
        }),
      },
      managedByTray: true,
      nowMs,
    });

    expect(
      withCode.some(
        (item) => item.kind === 'action' && item.label === 'Copy Setup Code (ABCD-EFGH)',
      ),
    ).toBe(true);
    expect(
      withCode.some((item) => item.kind === 'action' && item.label === 'Quit Prism Host'),
    ).toBe(true);

    const externalStopped = buildTrayMenuModel({
      connection: { kind: 'stopped', managedByTray: false, message: 'Stopped' },
      managedByTray: false,
      nowMs,
    });
    expect(
      externalStopped.some((item) => item.kind === 'action' && item.id === 'copy-setup-code'),
    ).toBe(false);
    expect(
      externalStopped.some((item) => item.kind === 'action' && item.label === 'Start Host'),
    ).toBe(true);
    expect(
      externalStopped.some((item) => item.kind === 'action' && item.label === 'Quit Tray'),
    ).toBe(true);
  });
});
