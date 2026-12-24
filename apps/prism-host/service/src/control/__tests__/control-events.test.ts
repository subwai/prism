import { makeFakeControlStatus } from '#control/__tests__/fake-control';
import { ControlEventBroadcaster } from '#control/control-events';
import { HostLogBuffer } from '#control/log-buffer';
import type { HostControlEvent } from '#control/types';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

function createListenerBag() {
  const listeners = new Map<string, (() => void)[]>();
  return {
    emit: (event: string) => {
      for (const listener of listeners.get(event) ?? []) {
        listener();
      }
      listeners.delete(event);
    },
    once: (event: string, listener: () => void) => {
      const existing = listeners.get(event) ?? [];
      existing.push(listener);
      listeners.set(event, existing);
    },
  };
}

function createFakeEventClient() {
  const reqBag = createListenerBag();
  const resBag = createListenerBag();
  const req = { once: reqBag.once } as unknown as IncomingMessage;
  const events: HostControlEvent[] = [];
  let statusCode = 0;
  let ended = false;
  const mockRes = {
    destroyed: false,
    end: () => {
      ended = true;
      resBag.emit('close');
      return mockRes;
    },
    flushHeaders: () => {
      // No-op in fake response.
    },
    once: resBag.once,
    statusCode: 0,
    get writableEnded() {
      return ended;
    },
    write: (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (line.trim().length > 0) {
          events.push(JSON.parse(line) as HostControlEvent);
        }
      }
      return true;
    },
    writeHead: (code: number) => {
      statusCode = code;
      mockRes.statusCode = code;
      return mockRes;
    },
  };

  return {
    disconnect: () => reqBag.emit('close'),
    events,
    isEnded: () => ended,
    req,
    res: mockRes as unknown as ServerResponse,
    statusCode: () => statusCode,
  };
}

describe('ControlEventBroadcaster NDJSON stream', () => {
  it('streams initial status, live logs, throttled & immediate status updates, heartbeats, and closes cleanly', () => {
    vi.useFakeTimers();
    try {
      let nowMs = 10_000;
      let hostName = 'Stream Host';
      const logBuffer = new HostLogBuffer({ nowMs: () => nowMs });
      const broadcaster = new ControlEventBroadcaster({
        getStatus: () => makeFakeControlStatus({ name: hostName }),
        heartbeatIntervalMs: 40,
        logBuffer,
        nowMs: () => nowMs,
        statusThrottleMs: 100,
      });

      const client = createFakeEventClient();
      broadcaster.attach(client.req, client.res, makeFakeControlStatus({ name: hostName }));
      expect(client.statusCode()).toBe(200);
      expect(broadcaster.clientCount).toBe(1);
      expect(client.events).toEqual([
        { kind: 'status', status: expect.objectContaining({ name: 'Stream Host' }) },
      ]);

      // Live log entries stream immediately.
      logBuffer.info('server', 'custom live log line');
      expect(client.events.at(-1)).toMatchObject({
        entry: { category: 'server', message: 'custom live log line' },
        kind: 'log',
      });

      // Immediate status change pushes at once.
      hostName = 'Renamed Host';
      broadcaster.notifyStatusChanged({ immediate: true });
      expect(client.events.at(-1)).toMatchObject({
        kind: 'status',
        status: { name: 'Renamed Host' },
      });

      // Non-immediate updates within throttle window coalesce into one after statusThrottleMs.
      nowMs += 20;
      hostName = 'Coalesced 1';
      broadcaster.notifyStatusChanged();
      hostName = 'Coalesced 2';
      broadcaster.notifyStatusChanged();
      expect(client.events.filter((event) => event.kind === 'status')).toHaveLength(2);

      nowMs += 80;
      vi.advanceTimersByTime(80);
      expect(client.events.filter((event) => event.kind === 'status')).toHaveLength(3);
      expect(client.events.findLast((event) => event.kind === 'status')).toMatchObject({
        status: { name: 'Coalesced 2' },
      });

      // Heartbeat ticks on interval.
      expect(client.events.some((event) => event.kind === 'heartbeat')).toBe(true);

      // Closing ends every attached client cleanly.
      broadcaster.close();
      expect(client.isEnded()).toBe(true);
      expect(broadcaster.clientCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cleans up disconnected clients and rejects attaches after close', () => {
    const logBuffer = new HostLogBuffer();
    const broadcaster = new ControlEventBroadcaster({
      getStatus: () => makeFakeControlStatus(),
      heartbeatIntervalMs: 0,
      logBuffer,
    });

    const client = createFakeEventClient();
    broadcaster.attach(client.req, client.res, makeFakeControlStatus());
    expect(broadcaster.clientCount).toBe(1);

    client.disconnect();
    expect(broadcaster.clientCount).toBe(0);

    broadcaster.close();
    const lateClient = createFakeEventClient();
    broadcaster.attach(lateClient.req, lateClient.res, makeFakeControlStatus());
    expect(lateClient.res.statusCode).toBe(503);
    expect(lateClient.isEnded()).toBe(true);
  });
});
