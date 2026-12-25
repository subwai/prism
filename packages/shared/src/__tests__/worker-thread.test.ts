import { WorkerClient, type WorkerResponse } from '#mechanisms/worker-client';
import { openWorkerChannel, type ThreadWorker, type WorkerThreadMessage } from '#worker-thread';
import { expect, onTestFinished, test, vi } from 'vitest';

interface DemoAPI {
  ping: (value: string) => Promise<string>;
}

/**
 * A fake Node `Worker` so lifecycle tests stay fast and exact. Mirrors Node's `EventEmitter` rule
 * that emitting `'error'` with no listener throws.
 */
class FakeWorker implements ThreadWorker {
  readonly posted: WorkerThreadMessage[] = [];
  terminated = 0;
  private readonly messageListeners: ((message: unknown) => void)[] = [];
  private readonly errorListeners: ((error: Error) => void)[] = [];
  private readonly exitListeners: ((code: number) => void)[] = [];

  constructor(
    private readonly options: {
      onPost?: (message: WorkerThreadMessage, worker: FakeWorker) => void;
      onTerminate?: (worker: FakeWorker) => void;
    } = {},
  ) {}

  on(event: 'message', listener: (message: unknown) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(
    event: 'message' | 'error',
    listener: ((message: unknown) => void) | ((error: Error) => void),
  ): this {
    if (event === 'message') {
      this.messageListeners.push(listener as (message: unknown) => void);
    } else {
      this.errorListeners.push(listener as (error: Error) => void);
    }
    return this;
  }

  once(_event: 'exit', listener: (exitCode: number) => void): this {
    this.exitListeners.push(listener);
    return this;
  }

  emitMessage(message: unknown): void {
    for (const listener of this.messageListeners) {
      listener(message);
    }
  }

  emitError(error: Error): void {
    if (this.errorListeners.length === 0) {
      throw error;
    }
    for (const listener of this.errorListeners) {
      listener(error);
    }
  }

  emitExit(code: number): void {
    for (const listener of this.exitListeners.splice(0)) {
      listener(code);
    }
  }

  postMessage(message: WorkerThreadMessage): void {
    this.posted.push(message);
    this.options.onPost?.(message, this);
  }

  terminate(): Promise<number> {
    this.terminated += 1;
    if (this.options.onTerminate) {
      this.options.onTerminate(this);
    } else {
      this.emitExit(1);
    }
    return Promise.resolve(1);
  }
}

function connectClient(worker: FakeWorker, closeTimeoutMs?: number) {
  const unexpectedExits: string[] = [];
  const opened: { channel?: ReturnType<typeof openWorkerChannel> } = {};
  const client = new WorkerClient<DemoAPI>((request) => opened.channel?.post(request));
  const channel = openWorkerChannel(worker, {
    closeTimeoutMs,
    onMessage: (message) => client.receive(message as WorkerResponse),
    onUnexpectedExit: (reason) => {
      unexpectedExits.push(reason);
      client.close(reason);
    },
  });
  opened.channel = channel;
  return { channel, client, unexpectedExits };
}

test('posts calls as discriminated messages and shuts down gracefully with { kind: "close" }', async () => {
  const worker = new FakeWorker({
    onPost(message, current) {
      switch (message.kind) {
        case 'call': {
          const [value] = message.request.args;
          queueMicrotask(() => {
            current.emitMessage({
              id: message.request.id,
              kind: 'value',
              value: `pong:${String(value)}`,
            } satisfies WorkerResponse);
          });
          break;
        }
        case 'close': {
          queueMicrotask(() => {
            current.emitExit(0);
          });
          break;
        }
        default: {
          message satisfies never;
        }
      }
    },
  });
  const { channel, client, unexpectedExits } = connectClient(worker);

  await expect(client.call('ping', 'hi')).resolves.toBe('pong:hi');
  expect(worker.posted).toEqual([
    { kind: 'call', request: { args: ['hi'], id: 0, method: 'ping' } },
  ]);

  await channel.close();
  expect(worker.posted.at(-1)).toEqual({ kind: 'close' });
  expect(worker.terminated).toBe(0);
  expect(unexpectedExits).toEqual([]);
});

test('close() returns immediately when the worker has already exited', async () => {
  const worker = new FakeWorker();
  const { channel, unexpectedExits } = connectClient(worker);

  worker.emitExit(0);
  expect(unexpectedExits).toEqual(['The worker thread exited unexpectedly.']);

  await channel.close();
  expect(worker.posted).toEqual([]);
  expect(worker.terminated).toBe(0);
});

test('repeated and concurrent close() calls only send { kind: "close" } once', async () => {
  const worker = new FakeWorker();
  const { channel } = connectClient(worker);

  const first = channel.close();
  const second = channel.close();
  expect(worker.posted).toEqual([{ kind: 'close' }]);

  worker.emitExit(0);
  await Promise.all([first, second]);
  await channel.close();
  expect(worker.posted).toEqual([{ kind: 'close' }]);
});

test('an unexpected worker error does not throw unhandled and rejects pending calls with its message', async () => {
  const worker = new FakeWorker();
  const { channel, client, unexpectedExits } = connectClient(worker);

  const pending = client.call('ping', 'hello');
  // Node emits `'error'` followed by `'exit'`. Without an `'error'` listener, EventEmitter would
  // throw here and crash the parent process.
  worker.emitError(new Error('SQLite crashed'));
  worker.emitExit(1);

  await expect(pending).rejects.toThrow('The worker thread failed: SQLite crashed');
  // Subsequent `'exit'` keeps the original error reason rather than notifying twice.
  expect(unexpectedExits).toEqual(['The worker thread failed: SQLite crashed']);
  await expect(client.call('ping', 'after')).rejects.toThrow(
    'The worker thread failed: SQLite crashed',
  );
  await channel.close();
});

test('an unexpected worker exit rejects pending calls and later post() calls', async () => {
  const worker = new FakeWorker();
  const { channel, client, unexpectedExits } = connectClient(worker);

  const pending = client.call('ping', 'hello');
  worker.emitExit(2);

  await expect(pending).rejects.toThrow('The worker thread exited with code 2.');
  expect(unexpectedExits).toEqual(['The worker thread exited with code 2.']);
  expect(() => channel.post({ args: [], id: 99, method: 'ping' })).toThrow(
    'The worker thread exited with code 2.',
  );
  await channel.close();
});

test('close() terminates the worker when posting { kind: "close" } throws', async () => {
  const worker = new FakeWorker({
    onPost(message) {
      if (message.kind === 'close') {
        throw new Error('Channel disconnected');
      }
    },
  });
  const { channel } = connectClient(worker);

  await channel.close();
  expect(worker.terminated).toBe(1);
});

test('close() terminates a stalled worker after the close timeout', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const worker = new FakeWorker();
  const { channel } = connectClient(worker, 500);

  let closed = false;
  const closing = channel.close().then(() => {
    closed = true;
  });
  expect(worker.posted).toEqual([{ kind: 'close' }]);

  await vi.advanceTimersByTimeAsync(499);
  expect(closed).toBe(false);
  expect(worker.terminated).toBe(0);

  await vi.advanceTimersByTimeAsync(1);
  await closing;
  expect(closed).toBe(true);
  expect(worker.terminated).toBe(1);
});
