import { readControlFile } from '#control/control-file';
import { HOST_CONTROL_PATHS, type HostControlEvent } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

interface OpenEventStream {
  close: () => void;
  closed: Promise<boolean>;
  events: HostControlEvent[];
  waitFor: (predicate: (events: readonly HostControlEvent[]) => boolean) => Promise<void>;
}

function connectControlEvents(port: number, token: string): Promise<OpenEventStream> {
  return new Promise((resolve, reject) => {
    const events: HostControlEvent[] = [];
    const waiters: (() => void)[] = [];
    let buffer = '';
    const { promise: closed, resolve: resolveClosed } = Promise.withResolvers<boolean>();

    const notifyWaiters = (): void => {
      for (const wake of waiters.splice(0)) {
        wake();
      }
    };

    const req = httpRequest(
      {
        headers: { authorization: `Bearer ${token}` },
        host: '127.0.0.1',
        method: 'GET',
        path: HOST_CONTROL_PATHS.events,
        port,
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Unexpected control events status ${res.statusCode}`));
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.length > 0) {
              events.push(JSON.parse(trimmed) as HostControlEvent);
            }
          }
          notifyWaiters();
        });
        res.on('end', () => {
          resolveClosed(true);
        });
        res.on('close', () => {
          resolveClosed(true);
        });

        resolve({
          close: () => {
            req.destroy();
          },
          closed,
          events,
          waitFor: async (predicate) => {
            const deadline = Date.now() + 3000;
            while (!predicate(events)) {
              if (Date.now() > deadline) {
                throw new Error(
                  `Timed out waiting for control event; received: ${JSON.stringify(events.map((item) => item.kind))}`,
                );
              }
              await new Promise<void>((wake) => {
                const timer = setTimeout(wake, 25);
                waiters.push(() => {
                  clearTimeout(timer);
                  wake();
                });
              });
            }
          },
        });
      },
    );
    req.on('error', () => {
      resolveClosed(true);
    });
    req.end();
  });
}

describe('GET /control/events NDJSON stream', () => {
  it('streams initial status, live status/log updates, heartbeats, and closes cleanly on host shutdown', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-events-');
    const host = await startPrismHost({
      announce: false,
      controlHeartbeatIntervalMs: 40,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Stream Host',
      port: 0,
      remoteAccess: false,
    });
    const control = readControlFile(dataDir);
    const port = control?.port ?? 0;
    const token = control?.token ?? '';

    const stream = await connectControlEvents(port, token);
    try {
      await stream.waitFor((items) => items.some((item) => item.kind === 'status'));
      const firstStatus = stream.events.find((item) => item.kind === 'status');
      expect(firstStatus?.kind).toBe('status');
      if (firstStatus?.kind === 'status') {
        expect(firstStatus.status.name).toBe('Stream Host');
      }

      host.logBuffer.info('server', 'custom live log line');
      await stream.waitFor((items) =>
        items.some((item) => item.kind === 'log' && item.entry.message === 'custom live log line'),
      );

      host.resetOwnership();
      await stream.waitFor((items) => items.filter((item) => item.kind === 'status').length >= 2);

      await stream.waitFor((items) => items.some((item) => item.kind === 'heartbeat'));
    } finally {
      await host.close();
      stream.close();
    }

    await stream.closed;
  });
});
