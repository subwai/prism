import { DEFAULT_LOG_BUFFER_CAPACITY, HostLogBuffer } from '#control/log-buffer';
import type { HostLogEntry } from '#control/types';
import { describe, expect, it } from 'vitest';

describe('HostLogBuffer', () => {
  it('defaults to 500 entries and preserves chronological order when wrapping around', () => {
    const defaultBuffer = new HostLogBuffer();
    expect(defaultBuffer.capacity).toBe(DEFAULT_LOG_BUFFER_CAPACITY);
    expect(defaultBuffer.size).toBe(0);
    expect(defaultBuffer.entries()).toEqual([]);

    let now = 1000;
    const buffer = new HostLogBuffer({ capacity: 3, nowMs: () => now });

    now = 1001;
    buffer.info('server', 'one');
    now = 1002;
    buffer.warn('auth', 'two');
    now = 1003;
    buffer.error('library', 'three');
    expect(buffer.size).toBe(3);
    expect(buffer.entries()).toEqual([
      { category: 'server', id: 1, level: 'info', message: 'one', timeMs: 1001 },
      { category: 'auth', id: 2, level: 'warn', message: 'two', timeMs: 1002 },
      { category: 'library', id: 3, level: 'error', message: 'three', timeMs: 1003 },
    ]);

    now = 1004;
    buffer.info('discovery', 'four');
    now = 1005;
    buffer.info('snapshots', 'five');

    expect(buffer.size).toBe(3);
    expect(buffer.entries().map((entry) => ({ id: entry.id, message: entry.message }))).toEqual([
      { id: 3, message: 'three' },
      { id: 4, message: 'four' },
      { id: 5, message: 'five' },
    ]);
  });

  it('notifies live subscribers, supports unsubscribe, and isolates throwing listeners', () => {
    const buffer = new HostLogBuffer({ capacity: 10, nowMs: () => 5000 });
    const received: HostLogEntry[] = [];

    buffer.subscribe(() => {
      throw new Error('broken listener');
    });
    const unsubscribe = buffer.subscribe((entry) => {
      received.push(entry);
    });

    const first = buffer.info('remote-access', 'mapped');
    unsubscribe();
    buffer.warn('server', 'after unsubscribe');

    expect(received).toEqual([first]);
    expect(buffer.size).toBe(2);
  });

  it('rejects non-positive or non-integer capacities', () => {
    expect(() => new HostLogBuffer({ capacity: 0 })).toThrow();
    expect(() => new HostLogBuffer({ capacity: -5 })).toThrow();
    expect(() => new HostLogBuffer({ capacity: 1.5 })).toThrow();
  });
});
