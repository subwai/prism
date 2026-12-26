import { WorkerClient, type WorkerResponse } from '#mechanisms/worker-client';
import { openWorkerChannel, type ThreadWorker, type WorkerThreadMessage } from '#worker-thread';
import { EventEmitter } from 'node:events';
import { expect, onTestFinished, test, vi } from 'vitest';

interface DemoAPI {
  ping: (value: string) => Promise<string>;
}

// oxlint-disable-next-line unicorn/prefer-event-target -- Node's Worker extends EventEmitter.
class FakeWorker extends EventEmitter implements ThreadWorker {
  readonly posted: WorkerThreadMessage[] = [];
  terminated = 0;

  constructor(
    private readonly onPost?: (message: WorkerThreadMessage, worker: FakeWorker) => void,
  ) {
    super();
  }

  postMessage(message: WorkerThreadMessage): void {
    this.posted.push(message);
    this.onPost?.(message, this);
  }

  terminate(): Promise<number> {
    this.terminated += 1;
    this.emit('exit', 1);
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
  const worker = new FakeWorker((message, current) => {
    if (message.kind === 'call') {
      const [value] = message.request.args;
      queueMicrotask(() =>
        current.emit('message', {
          id: message.request.id,
          kind: 'value',
          value: `pong:${String(value)}`,
        } satisfies WorkerResponse),
      );
    } else {
      queueMicrotask(() => current.emit('exit', 0));
    }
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

  worker.emit('exit', 0);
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

  worker.emit('exit', 0);
  await Promise.all([first, second]);
  await channel.close();
  expect(worker.posted).toEqual([{ kind: 'close' }]);
});

test('an unexpected worker error does not throw unhandled and rejects pending calls with its message', async () => {
  const worker = new FakeWorker();
  const { channel, client, unexpectedExits } = connectClient(worker);

  const pending = client.call('ping', 'hello');
  // Node emits `'error'` before `'exit'`; EventEmitter throws if no `'error'` listener is attached.
  worker.emit('error', new Error('SQLite crashed'));
  worker.emit('exit', 1);

  await expect(pending).rejects.toThrow('The worker thread failed: SQLite crashed');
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
  worker.emit('exit', 2);

  await expect(pending).rejects.toThrow('The worker thread exited with code 2.');
  expect(unexpectedExits).toEqual(['The worker thread exited with code 2.']);
  expect(() => channel.post({ args: [], id: 99, method: 'ping' })).toThrow(
    'The worker thread exited with code 2.',
  );
  await channel.close();
});

test('close() terminates the worker when posting { kind: "close" } throws', async () => {
  const worker = new FakeWorker((message) => {
    if (message.kind === 'close') {
      throw new Error('Channel disconnected');
    }
  });
  await connectClient(worker).channel.close();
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
