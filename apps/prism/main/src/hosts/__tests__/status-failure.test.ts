import { describeStatusFailure } from '#hosts/status-failure';
import { SyncTransportError } from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('describeStatusFailure', () => {
  it('counts refused, closed and timed-out connections as unreachable', () => {
    expect(describeStatusFailure(new Error('connect ECONNREFUSED'))).toEqual({
      error: 'connect ECONNREFUSED',
      kind: 'unreachable',
    });
    expect(describeStatusFailure(new SyncTransportError('timeout', 'Timed out')).kind).toBe(
      'unreachable',
    );
    expect(describeStatusFailure(new SyncTransportError('connection-closed', 'Closed')).kind).toBe(
      'unreachable',
    );
  });

  it('tells a refused key and a different host apart from an unreachable one', () => {
    expect(
      describeStatusFailure(
        new SyncTransportError('unauthorized', 'Device is not authorized.', { status: 403 }),
      ),
    ).toEqual({ kind: 'not-paired' });
    expect(describeStatusFailure(new SyncTransportError('pin-mismatch', 'Wrong key'))).toEqual({
      kind: 'different-host',
    });
    expect(describeStatusFailure(new SyncTransportError('http-error', 'Server error'))).toEqual({
      error: 'Server error',
      kind: 'failed',
    });
  });
});
