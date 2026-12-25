import { entry, LIBRARY_ROOT, spec } from '#__tests__/fixtures';
import { catalogFiles } from '#threads/__tests__/client-fixtures';
import { type Channel, type Connect, inProcessHost, openedLater } from '#threads/channels';
import { Catalog } from '#threads/client';
import { type CatalogThreadRole, openHost } from '#threads/host';
import {
  openWorkerChannel,
  type ThreadWorker,
  type WorkerThreadMessage,
} from '@prism/shared/worker-thread';
import { expect, onTestFinished, test, vi } from 'vitest';

/**
 * A fake `Worker` running an in-process catalog host behind `openWorkerChannel`, so tests can
 * crash or exit any individual role (`writer`, `reader`, `views`) without spawning OS threads.
 */
class FakeCatalogWorker implements ThreadWorker {
  terminated = 0;
  private holdCalls = false;
  private readonly messageListeners: ((message: unknown) => void)[] = [];
  private readonly errorListeners: ((error: Error) => void)[] = [];
  private readonly exitListeners: ((code: number) => void)[] = [];
  private readonly host;

  constructor(role: CatalogThreadRole, connect: Connect) {
    this.host = openHost(role, (event) => this.emitMessage({ event, kind: 'event' }), connect);
  }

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

  /** Stops answering incoming calls so the next call stays pending until a crash or exit. */
  holdIncomingCalls(): void {
    this.holdCalls = true;
  }

  /** Simulates an uncaught exception in the worker thread followed by thread exit. */
  crash(error: Error): void {
    this.host.close().catch(() => null);
    if (this.errorListeners.length === 0) {
      throw error;
    }
    for (const listener of this.errorListeners) {
      listener(error);
    }
    this.emitExit(1);
  }

  /** Simulates the worker exiting unexpectedly before `close()` is called. */
  exitEarly(code = 1): void {
    this.host.close().catch(() => null);
    this.emitExit(code);
  }

  postMessage(message: WorkerThreadMessage): void {
    switch (message.kind) {
      case 'close': {
        this.host.close().finally(() => this.emitExit(0));
        return;
      }
      case 'call': {
        if (this.holdCalls) {
          return;
        }
        queueMicrotask(() => {
          this.host.serve(message.request).then((response) => this.emitMessage(response));
        });
        return;
      }
      default: {
        message satisfies never;
      }
    }
  }

  terminate(): Promise<number> {
    this.terminated += 1;
    this.host.close().finally(() => this.emitExit(1));
    return Promise.resolve(1);
  }

  private emitMessage(message: unknown): void {
    for (const listener of this.messageListeners) {
      listener(message);
    }
  }

  private emitExit(code: number): void {
    for (const listener of this.exitListeners.splice(0)) {
      listener(code);
    }
  }
}

/** Creates a `Connect` backed by `FakeCatalogWorker`s and records each role's worker. */
function fakeThreadedConnect() {
  const workers = new Map<CatalogThreadRole['role'], FakeCatalogWorker>();
  const connect: Connect = (role, receive, onExit) => {
    const worker = new FakeCatalogWorker(role, connect);
    workers.set(role.role, worker);
    return openWorkerChannel(worker, {
      onMessage: receive,
      onUnexpectedExit: (reason) => onExit?.(reason),
    });
  };
  return { connect, workers };
}

test('when the writer thread crashes, pending calls reject, writes report failure, and close() resolves', async () => {
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {
    // Expected warning when the writer thread crashes mid-write.
  });
  onTestFinished(() => warn.mockRestore());

  const { connect, workers } = fakeThreadedConnect();
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, connect);
  onTestFinished(() => catalog.close());

  // Wait for the initial setup (`library` and reader start) to finish cleanly.
  await catalog.call('entryAt', 'missing.jpg');
  const writer = workers.get('writer');
  expect(writer).toBeDefined();

  const failedWrites: unknown[] = [];
  catalog.onWriteFailed((writes) => failedWrites.push(...writes));

  writer?.holdIncomingCalls();
  catalog.write({ entries: [entry('a.jpg')], kind: 'list' });
  const committed = catalog.committed();
  const pendingCall = catalog.call('rate', 'a.jpg', 4);

  writer?.crash(new Error('disk I/O failure'));

  await expect(pendingCall).rejects.toThrow('The worker thread failed: disk I/O failure');
  await committed;
  expect(failedWrites).toHaveLength(1);
  await catalog.close();
});

test('when the reader thread exits early, pending reads reject and close() resolves immediately', async () => {
  const { connect, workers } = fakeThreadedConnect();
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, connect);
  onTestFinished(() => catalog.close());

  await catalog.call('entryAt', 'missing.jpg');
  const reader = workers.get('reader');
  expect(reader).toBeDefined();

  reader?.holdIncomingCalls();
  const pendingRead = catalog.call('entryAt', 'a.jpg');
  reader?.exitEarly(1);

  await expect(pendingRead).rejects.toThrow('The worker thread exited with code 1.');
  await catalog.close();
});

test('when the views thread crashes, pending view calls reject and close() finishes cleanly', async () => {
  const { connect, workers } = fakeThreadedConnect();
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, connect);
  onTestFinished(() => catalog.close());

  await catalog.call('entryAt', 'missing.jpg');
  const views = workers.get('views');
  expect(views).toBeDefined();

  views?.holdIncomingCalls();
  const openingView = catalog.call('openView', 'v1', spec());
  views?.crash(new Error('views thread died'));

  await expect(openingView).rejects.toThrow('The worker thread failed: views thread died');
  await catalog.close();
});

test('openedLater drops held requests cleanly if the opened channel throws on post', async () => {
  const deferred = Promise.withResolvers<Channel | null>();
  const channel = openedLater(deferred.promise);
  channel.post({ args: [], id: 0, method: 'entryAt' });
  channel.post({ args: [], id: 1, method: 'entryAt' });

  let posts = 0;
  let closed = false;
  deferred.resolve({
    close() {
      closed = true;
      return Promise.resolve();
    },
    post() {
      posts += 1;
      throw new Error('The worker thread exited unexpectedly.');
    },
  });

  await channel.close();
  expect(posts).toBe(1);
  expect(closed).toBe(true);
});

test('inProcessHost still serves requests and closes cleanly', async () => {
  const catalog = new Catalog(catalogFiles(), LIBRARY_ROOT, inProcessHost);
  catalog.write({ entries: [entry('a.jpg')], kind: 'list' });
  await catalog.committed();
  expect(await catalog.call('entryAt', 'a.jpg')).toMatchObject({ id: 'a.jpg' });
  await catalog.close();
});
