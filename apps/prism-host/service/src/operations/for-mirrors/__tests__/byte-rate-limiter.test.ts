import { ByteRateLimiter } from '#operations/for-mirrors/byte-rate-limiter';
import { describe, expect, it } from 'vitest';

describe('ByteRateLimiter', () => {
  it('does not wait while the disks are idle, and paces while live reads are recent', async () => {
    let now = 10_000;
    const waits: number[] = [];
    const limiter = new ByteRateLimiter({
      activityWindowMs: 5000,
      bytesPerSecond: 1000,
      nowMs: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    const { signal } = new AbortController();

    await limiter.waitForBytes(500, signal);
    expect(waits).toEqual([]);
    expect(limiter.isThrottled()).toBe(false);

    limiter.noteDiskActivity();
    expect(limiter.isThrottled()).toBe(true);
    // First 500 B starts immediately and reserves 500 ms; second 500 B waits 500 ms.
    await limiter.waitForBytes(500, signal);
    await limiter.waitForBytes(500, signal);
    expect(waits).toEqual([500]);

    // After the activity window passes, reads run unthrottled again.
    now += 6000;
    expect(limiter.isThrottled()).toBe(false);
    await limiter.waitForBytes(500, signal);
    expect(waits).toEqual([500]);
  });
});
